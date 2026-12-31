const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const UPLOAD_SESSION_MS = 2 * 60 * 60 * 1000;
const DEFAULTS = {
  maxFileSize: 2 * 1024 * 1024 * 1024,
  maxStorageQuota: 8 * 1024 * 1024 * 1024,
  chunkSize: 8 * 1024 * 1024,
  maxClassA: 50000,
  maxClassB: 2000000
};
const DATA_PREFIX = 'files/';
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i;
const CSP = "default-src 'self'; base-uri 'self'; font-src 'self' https://fonts.gstatic.com; form-action 'self'; frame-ancestors 'self'; img-src 'self' data:; object-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; connect-src 'self'; upgrade-insecure-requests";
const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS files (slug TEXT PRIMARY KEY, filename TEXT NOT NULL, size INTEGER NOT NULL, content_type TEXT NOT NULL, uploaded_at TEXT NOT NULL, uploaded_ms INTEGER NOT NULL);',
  'CREATE INDEX IF NOT EXISTS idx_files_uploaded_ms ON files(uploaded_ms);',
  'CREATE TABLE IF NOT EXISTS uploads (upload_id TEXT PRIMARY KEY, slug TEXT NOT NULL, key TEXT NOT NULL, filename TEXT NOT NULL, size INTEGER NOT NULL, content_type TEXT NOT NULL, created_ms INTEGER NOT NULL, kind TEXT NOT NULL);',
  'CREATE TABLE IF NOT EXISTS budgets (month TEXT PRIMARY KEY, class_a INTEGER NOT NULL DEFAULT 0, class_b INTEGER NOT NULL DEFAULT 0);'
].join('\n');
const DATACOM_WORDS = [
  'ospf', 'bgp', 'mpls', 'vlan', 'router', 'switch', 'packet', 'frame', 'subnet',
  'gateway', 'ping', 'traceroute', 'latency', 'jitter', 'ethernet', 'fib', 'rib',
  'lsp', 'ldp', 'rsvp', 'vpls', 'vpws', 'evpn', 'vxlan', 'igmp', 'pim', 'multicast',
  'unicast', 'broadcast', 'dhcp', 'dns', 'tcp', 'udp', 'icmp', 'mtu', 'mss',
  'peering', 'transit', 'lldp', 'lacp', 'segment-routing', 'traffic-engineering'
];
const schemaStatus = new WeakMap();

function config(env) {
  const number = (value, fallback) => {
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
  };
  return {
    maxFileSize: number(env?.MAX_FILE_SIZE, DEFAULTS.maxFileSize),
    maxStorageQuota: number(env?.MAX_STORAGE_QUOTA, DEFAULTS.maxStorageQuota),
    chunkSize: number(env?.CHUNK_SIZE, DEFAULTS.chunkSize) || DEFAULTS.chunkSize,
    maxClassA: number(env?.MAX_CLASS_A, DEFAULTS.maxClassA),
    maxClassB: number(env?.MAX_CLASS_B, DEFAULTS.maxClassB)
  };
}

async function ensureSchema(env) {
  let pending = schemaStatus.get(env.DB);
  if (!pending) {
    pending = env.DB.exec(SCHEMA).catch((error) => {
      schemaStatus.delete(env.DB);
      throw error;
    });
    schemaStatus.set(env.DB, pending);
  }
  await pending;
}

function formatBytes(bytes) {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
}

function logActivity(event, details) {
  console.log(`[${new Date().toISOString()}] ${event.padEnd(8)} | ${details}`);
}

function harden(response) {
  const headers = new Headers(response.headers);
  headers.set('Content-Security-Policy', CSP);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });
}

function text(message, status = 200, extraHeaders = {}) {
  return new Response(message, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', ...extraHeaders }
  });
}

function sanitizeFilename(input) {
  if (typeof input !== 'string') return '';
  const base = input.split(/[\\/]/).pop() || '';
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return [...cleaned].slice(0, 255).join('');
}

function filenameFromHeader(request) {
  const raw = request.headers.get('x-file-name');
  if (!raw) return '';
  try {
    return sanitizeFilename(decodeURIComponent(raw));
  } catch {
    return sanitizeFilename(raw);
  }
}

function sanitizeContentType(input) {
  if (typeof input !== 'string') return 'application/octet-stream';
  const value = input.split(/[\r\n]/)[0].trim().slice(0, 200);
  return value || 'application/octet-stream';
}

function contentDisposition(filename) {
  const fallback = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'download';
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

function monthKey(now) {
  return now.toISOString().slice(0, 7);
}

async function reserveOps(env, classA, classB, cfg, now) {
  const row = await env.DB.prepare(
    `INSERT INTO budgets (month, class_a, class_b) VALUES (?, ?, ?)
     ON CONFLICT(month) DO UPDATE SET
       class_a = class_a + excluded.class_a,
       class_b = class_b + excluded.class_b
     WHERE budgets.class_a + excluded.class_a <= ? AND budgets.class_b + excluded.class_b <= ?
     RETURNING class_a, class_b`
  ).bind(monthKey(now), classA, classB, cfg.maxClassA, cfg.maxClassB).first();
  return row !== null;
}

async function purgeExpired(env, now) {
  const expired = (await env.DB.prepare('SELECT slug FROM files WHERE uploaded_ms <= ?').bind(now - RETENTION_MS).all()).results || [];
  for (const row of expired) {
    try {
      await env.FILES.delete(`${DATA_PREFIX}${row.slug}`);
      await env.DB.prepare('DELETE FROM files WHERE slug = ?').bind(row.slug).run();
      logActivity('PURGE', `Expired slug: ${row.slug}`);
    } catch (error) {
      console.warn('Expired object purge failed', row.slug, error);
    }
  }
}

async function purgeStaleUploads(env, now) {
  const stale = (await env.DB.prepare('SELECT upload_id, key, kind FROM uploads WHERE created_ms <= ?').bind(now - UPLOAD_SESSION_MS).all()).results || [];
  for (const row of stale) {
    if (row.kind === 'multipart') {
      try {
        await env.FILES.resumeMultipartUpload(row.key, row.upload_id).abort();
      } catch {
        // The lifecycle rule aborts anything still incomplete.
      }
    }
    await env.DB.prepare('DELETE FROM uploads WHERE upload_id = ?').bind(row.upload_id).run();
  }
}

async function usedSlugs(env) {
  const rows = (await env.DB.prepare('SELECT slug FROM files UNION SELECT slug FROM uploads').all()).results || [];
  return new Set(rows.map((row) => row.slug));
}

async function reserveSlot(env, slot, cfg) {
  const result = await env.DB.prepare(
    `INSERT INTO uploads (upload_id, slug, key, filename, size, content_type, created_ms, kind)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?
     WHERE (SELECT COALESCE(SUM(size), 0) FROM files) + (SELECT COALESCE(SUM(size), 0) FROM uploads) + ? <= ?`
  ).bind(slot.uploadId, slot.slug, slot.key, slot.filename, slot.size, slot.contentType, slot.createdMs, slot.kind, slot.size, cfg.maxStorageQuota).run();
  return result.meta.changes === 1;
}

async function finishUpload(env, uploadId, slug, filename, size, contentType, uploadedAt, uploadedMs) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM uploads WHERE upload_id = ?').bind(uploadId),
    env.DB.prepare('INSERT INTO files (slug, filename, size, content_type, uploaded_at, uploaded_ms) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(slug, filename, size, contentType, uploadedAt, uploadedMs)
  ]);
}

function randomIndex() {
  return crypto.getRandomValues(new Uint32Array(1))[0] % DATACOM_WORDS.length;
}

function generateSlug(used) {
  for (let attempts = 0; attempts < 100; attempts++) {
    const first = DATACOM_WORDS[randomIndex()];
    let second = DATACOM_WORDS[randomIndex()];
    while (second === first) second = DATACOM_WORDS[randomIndex()];
    const slug = `${first}-${second}`;
    if (!used.has(slug)) return slug;
  }
  return `share-${Date.now()}`;
}

async function handleList(env, cfg, now) {
  await purgeExpired(env, now.getTime());
  await purgeStaleUploads(env, now.getTime());
  const rows = (await env.DB.prepare('SELECT slug, filename, size, uploaded_at, uploaded_ms FROM files WHERE uploaded_ms > ? ORDER BY uploaded_ms DESC').bind(now.getTime() - RETENTION_MS).all()).results || [];
  const files = rows.map((row) => {
    const ageMs = now.getTime() - row.uploaded_ms;
    return {
      slug: row.slug,
      name: row.filename,
      size: row.size,
      uploadedAt: row.uploaded_at,
      expiresInDays: parseFloat(Math.max(0, 7 - ageMs / (1000 * 60 * 60 * 24)).toFixed(2))
    };
  });
  return json(files);
}

async function handleUpload(request, env, cfg, url, now) {
  const lengthHeader = request.headers.get('content-length');
  if (lengthHeader === null || !/^\d+$/.test(lengthHeader)) {
    return json({ error: 'Content-Length is required' }, 411);
  }
  const size = Number(lengthHeader);
  if (!Number.isSafeInteger(size)) return json({ error: 'Invalid Content-Length' }, 400);
  if (size > cfg.maxFileSize) {
    return json({ error: `File too large (max ${formatBytes(cfg.maxFileSize)})` }, 413);
  }
  const filename = filenameFromHeader(request);
  if (!filename) return json({ error: 'Missing or invalid X-File-Name header' }, 400);
  await purgeStaleUploads(env, now.getTime());
  await purgeExpired(env, now.getTime());

  const slug = generateSlug(await usedSlugs(env));
  const contentType = sanitizeContentType(request.headers.get('content-type'));
  const key = `${DATA_PREFIX}${slug}`;
  const reservationId = `single-${crypto.randomUUID()}`;
  const reserved = await reserveSlot(env, {
    uploadId: reservationId, slug, key, filename, size, contentType, createdMs: now.getTime(), kind: 'single'
  }, cfg);
  if (!reserved) {
    logActivity('WARN', `Upload rejected: shared quota exceeded for ${formatBytes(size)} file`);
    return json({ error: `Shared storage quota exceeded (Max ${formatBytes(cfg.maxStorageQuota)}). Please delete older files.` }, 413);
  }
  if (!await reserveOps(env, 1, 0, cfg, now)) {
    await env.DB.prepare('DELETE FROM uploads WHERE upload_id = ?').bind(reservationId).run();
    return json({ error: 'Monthly free R2 write budget reached. Try again next month.' }, 429);
  }
  let object;
  try {
    object = await env.FILES.put(key, request.body ?? new Uint8Array(), { httpMetadata: { contentType } });
  } catch (error) {
    await env.DB.prepare('DELETE FROM uploads WHERE upload_id = ?').bind(reservationId).run();
    throw error;
  }
  const actualSize = object?.size ?? size;
  const uploadedAt = now.toISOString();
  try {
    await finishUpload(env, reservationId, slug, filename, actualSize, contentType, uploadedAt, now.getTime());
  } catch (error) {
    await env.FILES.delete(key);
    throw error;
  }
  logActivity('UPLOAD', `File: "${filename}" (${slug}) | Size: ${formatBytes(actualSize)}`);
  return json({ success: true, slug, link: `${url.origin}/share/${slug}` });
}

async function handleInit(request, env, cfg, url, now) {
  const lengthHeader = request.headers.get('content-length');
  if (lengthHeader && Number(lengthHeader) > 16384) return json({ error: 'Request too large' }, 413);
  let payload;
  try {
    payload = await request.json();
  } catch {
    return json({ error: 'Invalid JSON payload' }, 400);
  }
  const filename = sanitizeFilename(payload?.filename);
  if (!filename) return json({ error: 'Missing or invalid filename' }, 400);
  const size = payload?.size;
  if (!Number.isInteger(size) || size <= 0) return json({ error: 'Invalid file size' }, 400);
  if (size > cfg.maxFileSize) {
    return json({ error: `File too large (max ${formatBytes(cfg.maxFileSize)})` }, 413);
  }
  const contentType = sanitizeContentType(payload?.contentType);
  await purgeStaleUploads(env, now.getTime());
  await purgeExpired(env, now.getTime());

  const slug = generateSlug(await usedSlugs(env));
  const key = `${DATA_PREFIX}${slug}`;
  const reservationId = `reserve-${crypto.randomUUID()}`;
  const reserved = await reserveSlot(env, {
    uploadId: reservationId, slug, key, filename, size, contentType, createdMs: now.getTime(), kind: 'reserve'
  }, cfg);
  if (!reserved) {
    logActivity('WARN', `Upload rejected: shared quota exceeded for ${formatBytes(size)} file`);
    return json({ error: `Shared storage quota exceeded (Max ${formatBytes(cfg.maxStorageQuota)}). Please delete older files.` }, 413);
  }
  if (!await reserveOps(env, 1, 0, cfg, now)) {
    await env.DB.prepare('DELETE FROM uploads WHERE upload_id = ?').bind(reservationId).run();
    return json({ error: 'Monthly free R2 write budget reached. Try again next month.' }, 429);
  }
  let upload;
  try {
    upload = await env.FILES.createMultipartUpload(key, { httpMetadata: { contentType } });
  } catch (error) {
    await env.DB.prepare('DELETE FROM uploads WHERE upload_id = ?').bind(reservationId).run();
    throw error;
  }
  try {
    await env.DB.prepare("UPDATE uploads SET upload_id = ?, kind = 'multipart' WHERE upload_id = ?").bind(upload.uploadId, reservationId).run();
  } catch (error) {
    await upload.abort().catch(() => {});
    await env.DB.prepare('DELETE FROM uploads WHERE upload_id = ?').bind(reservationId).run();
    throw error;
  }
  logActivity('INIT', `Upload session for "${filename}" (${slug}) | Size: ${formatBytes(size)}`);
  return json({
    success: true,
    slug,
    uploadId: upload.uploadId,
    partSize: cfg.chunkSize,
    link: `${url.origin}/share/${slug}`
  });
}

async function handlePart(request, env, cfg, uploadId, partNumberRaw, now) {
  if (!/^\d+$/.test(partNumberRaw)) return json({ error: 'Invalid part number' }, 400);
  const partNumber = Number(partNumberRaw);
  if (partNumber < 1 || partNumber > 10000) return json({ error: 'Invalid part number' }, 400);
  const pending = await env.DB.prepare("SELECT key, size FROM uploads WHERE upload_id = ? AND kind = 'multipart'").bind(uploadId).first();
  if (!pending) return json({ error: 'Upload session not found or expired' }, 404);
  const totalParts = Math.ceil(pending.size / cfg.chunkSize);
  if (partNumber > totalParts) return json({ error: 'Part number exceeds the declared file size' }, 400);
  const expectedLength = partNumber === totalParts ? pending.size - cfg.chunkSize * (totalParts - 1) : cfg.chunkSize;
  const lengthHeader = request.headers.get('content-length');
  if (lengthHeader === null || !/^\d+$/.test(lengthHeader)) return json({ error: 'Content-Length is required for each part' }, 411);
  if (Number(lengthHeader) !== expectedLength) return json({ error: 'Upload part does not match the declared file size' }, 400);
  if (!request.body) return json({ error: 'Upload part is empty' }, 400);
  if (!await reserveOps(env, 1, 0, cfg, now)) {
    return json({ error: 'Monthly free R2 write budget reached. Try again next month.' }, 429);
  }
  const upload = env.FILES.resumeMultipartUpload(pending.key, uploadId);
  const part = await upload.uploadPart(partNumber, request.body);
  return json({ success: true, partNumber: part.partNumber, etag: part.etag });
}

async function handleComplete(request, env, cfg, url, uploadId, now) {
  const pending = await env.DB.prepare("SELECT slug, key, filename, size, content_type FROM uploads WHERE upload_id = ? AND kind = 'multipart'").bind(uploadId).first();
  if (!pending) return json({ error: 'Upload session not found or expired' }, 404);
  let payload;
  try {
    payload = await request.json();
  } catch {
    return json({ error: 'Invalid JSON payload' }, 400);
  }
  const parts = payload?.parts;
  if (!Array.isArray(parts) || parts.length === 0 || parts.length > 10000) {
    return json({ error: 'Invalid parts list' }, 400);
  }
  const normalized = [];
  for (const part of parts) {
    if (!part || !Number.isInteger(part.partNumber) || part.partNumber < 1 || part.partNumber > 10000 || typeof part.etag !== 'string' || !part.etag) {
      return json({ error: 'Invalid part entry' }, 400);
    }
    normalized.push({ partNumber: part.partNumber, etag: part.etag });
  }
  normalized.sort((a, b) => a.partNumber - b.partNumber);
  const totalParts = Math.ceil(pending.size / cfg.chunkSize);
  if (normalized.length !== totalParts || normalized.some((part, index) => part.partNumber !== index + 1)) {
    return json({ error: 'Parts do not match the declared file size' }, 400);
  }
  if (!await reserveOps(env, 1, 0, cfg, now)) {
    return json({ error: 'Monthly free R2 write budget reached. Try again next month.' }, 429);
  }
  const upload = env.FILES.resumeMultipartUpload(pending.key, uploadId);
  const object = await upload.complete(normalized);
  if (object.size !== pending.size) {
    await Promise.all([env.FILES.delete(pending.key), env.DB.prepare('DELETE FROM uploads WHERE upload_id = ?').bind(uploadId).run()]);
    return json({ error: 'Uploaded size mismatch' }, 400);
  }
  const uploadedAt = now.toISOString();
  try {
    await finishUpload(env, uploadId, pending.slug, pending.filename, object.size, pending.content_type, uploadedAt, now.getTime());
  } catch (error) {
    await env.FILES.delete(pending.key);
    throw error;
  }
  logActivity('UPLOAD', `File: "${pending.filename}" (${pending.slug}) | Size: ${formatBytes(object.size)}`);
  return json({ success: true, slug: pending.slug, link: `${url.origin}/share/${pending.slug}` });
}

async function handleAbort(env, uploadId) {
  const pending = await env.DB.prepare("SELECT key, kind FROM uploads WHERE upload_id = ?").bind(uploadId).first();
  if (!pending) return json({ success: true });
  if (pending.kind === 'multipart') {
    try {
      await env.FILES.resumeMultipartUpload(pending.key, uploadId).abort();
    } catch (error) {
      console.warn('Multipart abort failed', error);
    }
  }
  await env.DB.prepare('DELETE FROM uploads WHERE upload_id = ?').bind(uploadId).run();
  return json({ success: true });
}

function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (match[1] === '' && match[2] === '') || size === 0) return 'invalid';
  let start;
  let end;
  if (match[1] === '') {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'invalid';
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= size || start > end) {
    return 'invalid';
  }
  return { start, end, length: end - start + 1 };
}

const READ_BUDGET_MESSAGE = 'Monthly free R2 read budget reached. Try again next month.';

async function handleDownload(request, env, cfg, slug, now) {
  if (!SLUG_RE.test(slug)) return text('File not found', 404);
  const meta = await env.DB.prepare('SELECT filename, size, content_type, uploaded_ms FROM files WHERE slug = ?').bind(slug).first();
  if (!meta) return text('File not found', 404);
  const dataKey = `${DATA_PREFIX}${slug}`;
  if (now.getTime() - meta.uploaded_ms > RETENTION_MS) {
    await env.FILES.delete(dataKey);
    await env.DB.prepare('DELETE FROM files WHERE slug = ?').bind(slug).run();
    logActivity('WARN', `Download attempt for expired slug: "${slug}"`);
    return text('File expired', 410);
  }
  const headers = new Headers({
    'Content-Type': meta.content_type || 'application/octet-stream',
    'Content-Disposition': contentDisposition(meta.filename || slug),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, no-store'
  });
  if (request.method === 'HEAD') {
    if (!await reserveOps(env, 0, 1, cfg, now)) return text(READ_BUDGET_MESSAGE, 503);
    const head = await env.FILES.head(dataKey);
    if (!head) {
      logActivity('ERROR', `Data missing for "${meta.filename || slug}" (${slug})`);
      return text('Physical file missing', 404);
    }
    headers.set('Content-Length', String(head.size));
    return new Response(null, { status: 200, headers });
  }
  const rangeHeader = request.headers.get('range');
  if (rangeHeader) {
    if (!await reserveOps(env, 0, 2, cfg, now)) return text(READ_BUDGET_MESSAGE, 503);
    const head = await env.FILES.head(dataKey);
    if (!head) {
      logActivity('ERROR', `Data missing for "${meta.filename || slug}" (${slug})`);
      return text('Physical file missing', 404);
    }
    const range = parseRange(rangeHeader, head.size);
    if (range === 'invalid') {
      headers.set('Content-Range', `bytes */${head.size}`);
      return new Response('Requested Range Not Satisfiable', { status: 416, headers });
    }
    const object = await env.FILES.get(dataKey, { range: { offset: range.start, length: range.length } });
    if (!object || !object.body) return text('File not found', 404);
    headers.set('Content-Range', `bytes ${range.start}-${range.end}/${head.size}`);
    headers.set('Content-Length', String(range.length));
    logActivity('DOWNLOAD', `File: "${meta.filename || slug}" (${slug}) | Range: ${range.start}-${range.end}`);
    return new Response(object.body, { status: 206, headers });
  }
  if (!await reserveOps(env, 0, 1, cfg, now)) return text(READ_BUDGET_MESSAGE, 503);
  const object = await env.FILES.get(dataKey);
  if (!object || !object.body) {
    logActivity('ERROR', `Data missing for "${meta.filename || slug}" (${slug})`);
    return text('Physical file missing', 404);
  }
  headers.set('Content-Length', String(object.size));
  logActivity('DOWNLOAD', `File: "${meta.filename || slug}" (${slug}) | Size: ${formatBytes(object.size)}`);
  return new Response(object.body, { status: 200, headers });
}

async function handleDelete(env, slug) {
  if (!SLUG_RE.test(slug)) return json({ error: 'File not found' }, 404);
  const meta = await env.DB.prepare('SELECT filename FROM files WHERE slug = ?').bind(slug).first();
  if (!meta) return json({ error: 'File not found' }, 404);
  await env.FILES.delete(`${DATA_PREFIX}${slug}`);
  await env.DB.prepare('DELETE FROM files WHERE slug = ?').bind(slug).run();
  logActivity('DELETE', `File: "${meta.filename || slug}" (${slug}) | Reason: user request`);
  return json({ success: true });
}

async function handleLogEvent(request) {
  const lengthHeader = request.headers.get('content-length');
  if (lengthHeader && Number(lengthHeader) > 10000) return json({ error: 'Request too large' }, 413);
  let payload;
  try {
    payload = await request.json();
  } catch {
    return json({ error: 'Invalid JSON payload' }, 400);
  }
  const { event, details } = payload || {};
  if (typeof event !== 'string' || typeof details !== 'string') {
    return json({ error: 'Invalid log payload' }, 400);
  }
  const clean = (value, max) => value.replace(/[\r\n\x00-\x1f\x7f]/g, ' ').slice(0, max).trim();
  console.log(JSON.stringify({ activity: 'CLIENT_EVENT', event: clean(event, 80), details: clean(details, 200) }));
  return json({ success: true });
}

function decodeParam(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      const { pathname } = url;
      const method = request.method.toUpperCase();
      const cfg = config(env);
      const now = new Date();
      await ensureSchema(env);

      if (pathname === '/api/files' && method === 'GET') {
        return harden(await handleList(env, cfg, now));
      }
      if (pathname === '/api/upload' && method === 'POST') {
        return harden(await handleUpload(request, env, cfg, url, now));
      }
      if (pathname === '/api/upload/init' && method === 'POST') {
        return harden(await handleInit(request, env, cfg, url, now));
      }
      let match = pathname.match(/^\/api\/upload\/([^/]+)\/parts\/([^/]+)$/);
      if (match && method === 'PUT') {
        const uploadId = decodeParam(match[1]);
        if (!uploadId) return harden(json({ error: 'Invalid upload id' }, 400));
        return harden(await handlePart(request, env, cfg, uploadId, match[2], now));
      }
      match = pathname.match(/^\/api\/upload\/([^/]+)\/complete$/);
      if (match && method === 'POST') {
        const uploadId = decodeParam(match[1]);
        if (!uploadId) return harden(json({ error: 'Invalid upload id' }, 400));
        return harden(await handleComplete(request, env, cfg, url, uploadId, now));
      }
      match = pathname.match(/^\/api\/upload\/([^/]+)$/);
      if (match && method === 'DELETE') {
        const uploadId = decodeParam(match[1]);
        if (!uploadId) return harden(json({ error: 'Invalid upload id' }, 400));
        return harden(await handleAbort(env, uploadId));
      }
      match = pathname.match(/^\/download\/([^/]+)$/);
      if (match && (method === 'GET' || method === 'HEAD')) {
        const slug = decodeParam(match[1]);
        if (!slug) return harden(text('File not found', 404));
        return harden(await handleDownload(request, env, cfg, slug, now));
      }
      match = pathname.match(/^\/api\/files\/([^/]+)$/);
      if (match && method === 'DELETE') {
        const slug = decodeParam(match[1]);
        if (!slug) return harden(json({ error: 'File not found' }, 404));
        return harden(await handleDelete(env, slug));
      }
      if (pathname === '/api/log-event' && method === 'POST') {
        return harden(await handleLogEvent(request));
      }
      if (/^\/share\/[^/]+\/?$/.test(pathname) && (method === 'GET' || method === 'HEAD')) {
        const indexRequest = new Request(new URL('/index.html', url.origin), {
          method,
          headers: request.headers
        });
        return harden(await env.ASSETS.fetch(indexRequest));
      }
      if (pathname.startsWith('/api/')) {
        return harden(json({ error: 'Not found' }, 404));
      }
      if (method === 'GET' || method === 'HEAD') {
        return harden(await env.ASSETS.fetch(request));
      }
      return harden(text('Not found', 404));
    } catch (error) {
      console.error('TwoDrive request failed', error);
      return harden(json({ error: 'Internal server error' }, 500));
    }
  }
};
