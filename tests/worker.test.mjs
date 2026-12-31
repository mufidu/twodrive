import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import worker from '../worker/index.mjs';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
const encoder = new TextEncoder();

async function toBytes(value) {
  if (value === null || value === undefined) return new Uint8Array();
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (typeof value === 'string') return encoder.encode(value);
  if (typeof value.getReader === 'function') {
    const reader = value.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      chunks.push(chunk);
      total += chunk.length;
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }
  throw new Error('Unsupported body type in mock R2');
}

class MockBucket {
  constructor() {
    this.objects = new Map();
    this.uploads = new Map();
    this.counter = 0;
  }

  async put(key, value, options = {}) {
    const bytes = await toBytes(value);
    const entry = { bytes, httpMetadata: options.httpMetadata || {} };
    this.objects.set(key, entry);
    return { key, size: bytes.length, httpMetadata: entry.httpMetadata, uploaded: new Date() };
  }

  async head(key) {
    const entry = this.objects.get(key);
    if (!entry) return null;
    return { key, size: entry.bytes.length, httpMetadata: entry.httpMetadata, uploaded: new Date() };
  }

  async get(key, options = {}) {
    const entry = this.objects.get(key);
    if (!entry) return null;
    let bytes = entry.bytes;
    let range = null;
    if (options.range) {
      const { offset, length } = options.range;
      bytes = entry.bytes.slice(offset, offset + length);
      range = { offset, length };
    }
    return {
      key,
      size: entry.bytes.length,
      httpMetadata: entry.httpMetadata,
      uploaded: new Date(),
      range,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        }
      }),
      text: async () => new TextDecoder().decode(bytes)
    };
  }

  async delete(key) {
    this.objects.delete(key);
  }

  async createMultipartUpload(key, options = {}) {
    const uploadId = `upload-${++this.counter}`;
    this.uploads.set(uploadId, { key, options, parts: new Map() });
    return { key, uploadId, ...this._handle(key, uploadId) };
  }

  resumeMultipartUpload(key, uploadId) {
    const upload = this.uploads.get(uploadId);
    if (!upload || upload.key !== key) throw new Error('Multipart upload not found');
    return { key, uploadId, ...this._handle(key, uploadId) };
  }

  _handle(key, uploadId) {
    return {
      uploadPart: async (partNumber, value) => {
        const upload = this.uploads.get(uploadId);
        if (!upload) throw new Error('Multipart upload not found');
        const bytes = await toBytes(value);
        const etag = `etag-${partNumber}-${bytes.length}`;
        upload.parts.set(partNumber, { bytes, etag });
        return { partNumber, etag };
      },
      complete: async (parts) => {
        const upload = this.uploads.get(uploadId);
        if (!upload) throw new Error('Multipart upload not found');
        const chunks = [];
        for (const part of parts) {
          const stored = upload.parts.get(part.partNumber);
          if (!stored || stored.etag !== part.etag) throw new Error('Invalid part');
          chunks.push(stored.bytes);
        }
        const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
        const bytes = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.length;
        }
        this.uploads.delete(uploadId);
        return this.put(key, bytes, upload.options);
      },
      abort: async () => {
        this.uploads.delete(uploadId);
      }
    };
  }
}

class D1Statement {
  constructor(database, sql) {
    this.database = database;
    this.sql = sql;
    this.params = [];
  }

  bind(...params) {
    this.params = params;
    return this;
  }

  async first() {
    return this.database.prepare(this.sql).get(...this.params) ?? null;
  }

  async all() {
    return { success: true, results: this.database.prepare(this.sql).all(...this.params), meta: {} };
  }

  async run() {
    const result = this.database.prepare(this.sql).run(...this.params);
    return { success: true, results: [], meta: { changes: result.changes, last_row_id: Number(result.lastInsertRowid) } };
  }
}

class MockD1 {
  constructor() {
    this.database = new DatabaseSync(':memory:');
  }

  prepare(sql) {
    return new D1Statement(this.database, sql);
  }

  async exec(sql) {
    this.database.exec(sql);
    return { count: 1, duration: 0 };
  }

  async batch(statements) {
    this.database.exec('BEGIN');
    try {
      const results = [];
      for (const statement of statements) {
        results.push(/^\s*SELECT/i.test(statement.sql) ? await statement.all() : await statement.run());
      }
      this.database.exec('COMMIT');
      return results;
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }
}

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml'
};

const assets = {
  async fetch(request) {
    const pathname = decodeURIComponent(new URL(request.url).pathname);
    const relative = pathname === '/' ? '/index.html' : pathname;
    const file = path.join(PUBLIC_DIR, relative);
    if (!file.startsWith(PUBLIC_DIR) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      return new Response('Not Found', { status: 404 });
    }
    return new Response(fs.readFileSync(file), {
      status: 200,
      headers: { 'Content-Type': CONTENT_TYPES[path.extname(file)] || 'application/octet-stream' }
    });
  }
};

function makeEnv(overrides = {}) {
  return {
    FILES: new MockBucket(),
    DB: new MockD1(),
    ASSETS: assets,
    MAX_FILE_SIZE: '1000',
    MAX_STORAGE_QUOTA: '1000',
    CHUNK_SIZE: '8',
    MAX_CLASS_A: '1000',
    MAX_CLASS_B: '1000',
    ...overrides
  };
}

function call(env, pathname, init = {}) {
  return worker.fetch(new Request(`https://twodrive.mufidu.com${pathname}`, init), env);
}

function singleUpload(env, filename, body, contentType = 'text/plain') {
  const bytes = typeof body === 'string' ? encoder.encode(body) : body;
  return call(env, '/api/upload', {
    method: 'POST',
    headers: {
      'X-File-Name': encodeURIComponent(filename),
      'Content-Type': contentType,
      'Content-Length': String(bytes.length)
    },
    body: bytes
  });
}

test('Static assets, share fallback, and security headers', async () => {
  const env = makeEnv();
  const home = await call(env, '/');
  assert.equal(home.status, 200);
  assert.match(await home.text(), /<title>TwoDrive<\/title>/);
  assert.match(home.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(home.headers.get('x-content-type-options'), 'nosniff');

  const css = await call(env, '/style.css');
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /text\/css/);

  const icon = await call(env, '/favicon.svg');
  assert.equal(icon.status, 200);
  assert.match(icon.headers.get('content-type'), /image\/svg\+xml/);
  assert.match(await icon.text(), /#a23e19/i);

  const shared = await call(env, '/share/any-slug');
  assert.equal(shared.status, 200);
  assert.match(await shared.text(), /<h1 class="wordmark">TwoDrive<\/h1>/);

  assert.equal((await call(env, '/non-existent-route')).status, 404);
  assert.equal((await call(env, '/api/nope')).status, 404);
});

test('Single-shot upload, list, download, HEAD, and delete lifecycle', async () => {
  const env = makeEnv();
  assert.deepEqual(await (await call(env, '/api/files')).json(), []);

  const payload = 'hello datacom world';
  const upload = await singleUpload(env, 'test.txt', payload);
  assert.equal(upload.status, 200);
  const result = await upload.json();
  assert.equal(result.success, true);
  assert.ok(result.slug);
  const words = result.slug.split('-');
  assert.equal(words.length, 2);
  assert.notEqual(words[0], words[1]);
  assert.ok(result.link.includes(`/share/${result.slug}`));

  const list = await (await call(env, '/api/files')).json();
  assert.equal(list.length, 1);
  assert.equal(list[0].slug, result.slug);
  assert.equal(list[0].name, 'test.txt');
  assert.equal(list[0].size, encoder.encode(payload).length);
  assert.ok(list[0].expiresInDays > 6.9 && list[0].expiresInDays <= 7);

  const download = await call(env, `/download/${result.slug}`);
  assert.equal(download.status, 200);
  assert.equal(await download.text(), payload);
  assert.equal(download.headers.get('content-type'), 'text/plain');
  assert.equal(download.headers.get('accept-ranges'), 'bytes');
  assert.equal(download.headers.get('content-length'), String(encoder.encode(payload).length));
  assert.match(download.headers.get('content-disposition'), /^attachment; filename="test\.txt"/);
  assert.equal(download.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(download.headers.get('content-security-policy'));

  const head = await call(env, `/download/${result.slug}`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), String(encoder.encode(payload).length));
  assert.equal(await head.text(), '');

  const deleted = await call(env, `/api/files/${result.slug}`, { method: 'DELETE' });
  assert.equal(deleted.status, 200);
  assert.equal((await deleted.json()).success, true);
  assert.deepEqual(await (await call(env, '/api/files')).json(), []);
  assert.equal((await call(env, `/download/${result.slug}`)).status, 404);
  assert.equal(env.FILES.objects.size, 0);
});

test('Multipart upload supports large files, range downloads, and abort', async () => {
  const env = makeEnv();
  const content = '0123456789abcdef';
  const init = await call(env, '/api/upload/init', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename: 'range name.txt', size: content.length, contentType: 'text/plain' })
  });
  assert.equal(init.status, 200);
  const session = await init.json();
  assert.equal(session.success, true);
  assert.equal(session.partSize, 8);
  assert.ok(session.uploadId);

  const extraPart = await call(env, `/api/upload/${encodeURIComponent(session.uploadId)}/parts/3`, {
    method: 'PUT',
    headers: { 'Content-Length': '8' },
    body: encoder.encode('12345678')
  });
  assert.equal(extraPart.status, 400);
  const wrongSize = await call(env, `/api/upload/${encodeURIComponent(session.uploadId)}/parts/1`, {
    method: 'PUT',
    headers: { 'Content-Length': '7' },
    body: encoder.encode('1234567')
  });
  assert.equal(wrongSize.status, 400);

  const parts = [];
  for (let index = 0; index < 2; index++) {
    const chunk = encoder.encode(content.slice(index * 8, (index + 1) * 8));
    const part = await call(env, `/api/upload/${encodeURIComponent(session.uploadId)}/parts/${index + 1}`, {
      method: 'PUT',
      headers: { 'Content-Length': String(chunk.length) },
      body: chunk
    });
    assert.equal(part.status, 200);
    const uploaded = await part.json();
    assert.equal(uploaded.success, true);
    assert.equal(uploaded.partNumber, index + 1);
    parts.push({ partNumber: uploaded.partNumber, etag: uploaded.etag });
  }
  const complete = await call(env, `/api/upload/${encodeURIComponent(session.uploadId)}/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ parts })
  });
  assert.equal(complete.status, 200);
  const done = await complete.json();
  assert.equal(done.success, true);
  assert.equal(done.slug, session.slug);

  const list = await (await call(env, '/api/files')).json();
  assert.equal(list.length, 1);
  assert.equal(list[0].name, 'range name.txt');
  assert.equal(list[0].size, content.length);

  const range = await call(env, `/download/${session.slug}`, { headers: { Range: 'bytes=2-5' } });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('content-range'), 'bytes 2-5/16');
  assert.equal(range.headers.get('content-length'), '4');
  assert.equal(await range.text(), '2345');
  assert.ok(range.headers.get('content-disposition').includes("filename*=UTF-8''range%20name.txt"));

  const suffix = await call(env, `/download/${session.slug}`, { headers: { Range: 'bytes=-4' } });
  assert.equal(suffix.status, 206);
  assert.equal(suffix.headers.get('content-range'), 'bytes 12-15/16');
  assert.equal(await suffix.text(), 'cdef');

  const full = await call(env, `/download/${session.slug}`);
  assert.equal(full.status, 200);
  assert.equal(await full.text(), content);

  const invalid = await call(env, `/download/${session.slug}`, { headers: { Range: 'bytes=99-100' } });
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get('content-range'), 'bytes */16');

  const second = await call(env, '/api/upload/init', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename: 'abandon.bin', size: 20, contentType: 'application/octet-stream' })
  });
  const secondSession = await second.json();
  const abort = await call(env, `/api/upload/${encodeURIComponent(secondSession.uploadId)}`, { method: 'DELETE' });
  assert.equal(abort.status, 200);
  const afterAbort = await call(env, `/api/upload/${encodeURIComponent(secondSession.uploadId)}/parts/1`, {
    method: 'PUT',
    headers: { 'Content-Length': '8' },
    body: encoder.encode('12345678')
  });
  assert.equal(afterAbort.status, 404);
  assert.equal(env.FILES.uploads.size, 0);
});

test('Expired files return 410 and are purged from R2 and metadata', async () => {
  const env = makeEnv();
  const uploaded = await (await singleUpload(env, 'expired.txt', 'old payload')).json();
  const old = Date.now() - 8 * 24 * 60 * 60 * 1000;
  await env.DB.prepare('UPDATE files SET uploaded_ms = ?, uploaded_at = ? WHERE slug = ?')
    .bind(old, new Date(old).toISOString(), uploaded.slug).run();

  const download = await call(env, `/download/${uploaded.slug}`);
  assert.equal(download.status, 410);
  assert.equal(await download.text(), 'File expired');
  assert.equal(env.FILES.objects.has(`files/${uploaded.slug}`), false);
  assert.deepEqual(await (await call(env, '/api/files')).json(), []);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS count FROM files').first()).count, 0);
});

test('Storage quota rejects overflow and counts pending multipart reservations', async () => {
  const env = makeEnv({ MAX_STORAGE_QUOTA: '20' });
  assert.equal((await singleUpload(env, 'first.txt', '123456789012')).status, 200);
  const overflow = await singleUpload(env, 'second.txt', '1234567890');
  assert.equal(overflow.status, 413);
  assert.match((await overflow.json()).error, /Shared storage quota exceeded/);
  assert.equal((await call(env, '/api/files').then((response) => response.json())).length, 1);

  const small = makeEnv({ MAX_STORAGE_QUOTA: '30' });
  assert.equal((await singleUpload(small, 'first.txt', '123456789012')).status, 200);
  const init = await call(small, '/api/upload/init', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename: 'pending.bin', size: 19, contentType: 'application/octet-stream' })
  });
  assert.equal(init.status, 413);
  const pending = await call(small, '/api/upload/init', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename: 'pending.bin', size: 18, contentType: 'application/octet-stream' })
  });
  assert.equal(pending.status, 200);
  const blocked = await singleUpload(small, 'third.txt', 'x');
  assert.equal(blocked.status, 413);
});

test('Monthly R2 operation budgets stop writes and reads before paid usage', async () => {
  const writeEnv = makeEnv({ MAX_CLASS_A: '2' });
  assert.equal((await singleUpload(writeEnv, 'one.txt', 'one')).status, 200);
  assert.equal((await singleUpload(writeEnv, 'two.txt', 'two')).status, 200);
  const limited = await singleUpload(writeEnv, 'three.txt', 'three');
  assert.equal(limited.status, 429);
  assert.match((await limited.json()).error, /free R2 write budget/);
  assert.equal((await call(writeEnv, '/api/files').then((response) => response.json())).length, 2);

  const readEnv = makeEnv({ MAX_CLASS_B: '1' });
  const uploaded = await (await singleUpload(readEnv, 'read.txt', 'readable')).json();
  assert.equal((await call(readEnv, `/download/${uploaded.slug}`)).status, 200);
  const blocked = await call(readEnv, `/download/${uploaded.slug}`);
  assert.equal(blocked.status, 503);
  assert.match(await blocked.text(), /free R2 read budget/);
});

test('Filenames are sanitized and log events are validated', async () => {
  const env = makeEnv();
  const missing = await call(env, '/api/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain', 'Content-Length': '3' },
    body: encoder.encode('abc')
  });
  assert.equal(missing.status, 400);

  const uploaded = await (await singleUpload(env, '../../dangerous name#1.txt', 'payload')).json();
  const list = await (await call(env, '/api/files')).json();
  assert.equal(list[0].name, 'dangerous name#1.txt');
  const download = await call(env, `/download/${uploaded.slug}`);
  assert.equal(download.headers.get('content-disposition').includes('../'), false);

  const bad = await call(env, '/api/log-event', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ event: 123, details: {} })
  });
  assert.equal(bad.status, 400);
  const good = await call(env, '/api/log-event', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ event: 'COPY', details: 'Link copied\nFAKE_LOG_ENTRY' })
  });
  assert.equal(good.status, 200);
  assert.equal((await good.json()).success, true);
});
