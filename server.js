const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { Transform, pipeline } = require('stream');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

class ThrottleTransform extends Transform {
  constructor(rateLimitBps) {
    super();
    this.rateLimitBps = rateLimitBps; // bytes per second
    this.chunkSize = 8 * 1024; // 8KB slices for smooth buffer pacing
    this.timer = null;
    this.isDestroyed = false;
  }

  _transform(chunk, encoding, callback) {
    if (!this.rateLimitBps || this.rateLimitBps <= 0) {
      this.push(chunk);
      return callback();
    }

    let offset = 0;
    const processNext = () => {
      if (this.isDestroyed) return;
      if (offset >= chunk.length) {
        return callback();
      }
      const end = Math.min(offset + this.chunkSize, chunk.length);
      const slice = chunk.subarray(offset, end);
      offset = end;
      this.push(slice);

      const delayMs = Math.round((slice.length / this.rateLimitBps) * 1000);
      if (delayMs <= 0) {
        processNext();
      } else {
        this.timer = setTimeout(processNext, delayMs);
      }
    };

    processNext();
  }

  _destroy(err, callback) {
    this.isDestroyed = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    callback(err);
  }
}

const DOWNLOAD_RATE_LIMIT = process.env.DOWNLOAD_RATE_LIMIT
  ? parseInt(process.env.DOWNLOAD_RATE_LIMIT, 10)
  : (process.env.NODE_ENV === 'test' ? 0 : 40 * 1024);

const app = express();
app.set('trust proxy', 1);

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com"],
      imgSrc: ["'self'", "data:"],
      connectSrc: ["'self'"]
    }
  },
  crossOriginEmbedderPolicy: false
}));

const isTestEnv = process.env.NODE_ENV === 'test';

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isTestEnv ? 10000 : 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later.' }
});

const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isTestEnv ? 10000 : 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Upload rate limit exceeded. Please wait before uploading more files.' }
});

const logLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isTestEnv ? 10000 : 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Log rate limit exceeded.' }
});

const MAX_STORAGE_QUOTA = process.env.MAX_STORAGE_QUOTA
  ? parseInt(process.env.MAX_STORAGE_QUOTA, 10)
  : 10 * 1024 * 1024 * 1024; // 10 GB default

app.use(express.json({ limit: '100kb' }));
app.use('/api/', apiLimiter);

const FILES_DIR = process.env.NODE_ENV === 'test'
  ? path.join(__dirname, 'shared_files_test')
  : path.join(__dirname, 'shared_files');
if (!fs.existsSync(FILES_DIR)) {
  fs.mkdirSync(FILES_DIR, { recursive: true });
}

const METADATA_PATH = process.env.NODE_ENV === 'test'
  ? path.join(__dirname, 'metadata.test.json')
  : path.join(__dirname, 'metadata.json');
const LOG_FILE = path.join(__dirname, 'activity.log');

// Pretty Logger
function formatBytes(bytes) {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

function logActivity(emoji, event, details, isError = false) {
  const timestamp = new Date().toISOString().replace('T', ' ').substring(0, 19);
  const color = isError ? '\x1b[31m' : (event === 'UPLOAD' ? '\x1b[32m' : (event === 'DOWNLOAD' ? '\x1b[36m' : (event === 'DELETE' ? '\x1b[35m' : '\x1b[33m')));
  const logMsg = `[${timestamp}] ${emoji} ${color}${event.padEnd(8)}\x1b[0m | ${details}`;
  
  console.log(logMsg);
  
  // Write to log file (strip ANSI colors)
  const plainMsg = `[${timestamp}] ${emoji} ${event.padEnd(8)} | ${details.replace(/\x1b\[\d+m/g, '')}\n`;
  try {
    fs.appendFileSync(LOG_FILE, plainMsg);
  } catch (e) {
    console.error('Failed to write to activity.log:', e);
  }
}

const DATACOM_WORDS = [
  'ospf', 'bgp', 'mpls', 'vlan', 'router', 'switch', 'packet', 'frame', 'subnet',
  'gateway', 'ping', 'traceroute', 'latency', 'jitter', 'ethernet', 'fib', 'rib',
  'lsp', 'ldp', 'rsvp', 'vpls', 'vpws', 'evpn', 'vxlan', 'igmp', 'pim', 'multicast',
  'unicast', 'broadcast', 'dhcp', 'dns', 'tcp', 'udp', 'icmp', 'mtu', 'mss',
  'peering', 'transit', 'lldp', 'lacp', 'segment-routing', 'traffic-engineering'
];

function loadMetadata() {
  if (!fs.existsSync(METADATA_PATH)) return {};
  try {
    const data = fs.readFileSync(METADATA_PATH, 'utf8');
    return JSON.parse(data);
  } catch (e) {
    logActivity('❌', 'ERROR', `Failed to read/parse metadata.json: ${e.message}`, true);
    throw e;
  }
}

let metadata = loadMetadata();
app.metadata = metadata;

function getTotalStorageUsage() {
  return Object.values(metadata).reduce((acc, file) => acc + (file.size || 0), 0);
}
app.getTotalStorageUsage = getTotalStorageUsage;

async function saveMetadata() {
  const tmpPath = `${METADATA_PATH}.${Date.now()}_${Math.random().toString(36).slice(2)}.tmp`;
  await fs.promises.writeFile(tmpPath, JSON.stringify(metadata, null, 2), 'utf8');
  await fs.promises.rename(tmpPath, METADATA_PATH);
}
app.saveMetadata = saveMetadata;

async function deleteFileBySlug(slug, reason = 'user request') {
  const info = metadata[slug];
  if (!info) return false;
  const filePath = path.join(FILES_DIR, info.savedName);
  try {
    await fs.promises.unlink(filePath);
  } catch (e) {
    if (e.code !== 'ENOENT') {
      logActivity('❌', 'ERROR', `Failed to delete physical file ${filePath}: ${e.message}`, true);
      throw e;
    }
  }
  delete metadata[slug];
  await saveMetadata();
  logActivity('🗑️', 'DELETE', `File: "${info.filename}" (${slug}) | Reason: ${reason}`);
  return true;
}
app.deleteFileBySlug = deleteFileBySlug;

const asyncHandler = fn => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

function generateSlug(meta) {
  let attempts = 0;
  while (attempts < 100) {
    const w1 = DATACOM_WORDS[Math.floor(Math.random() * DATACOM_WORDS.length)];
    let w2 = DATACOM_WORDS[Math.floor(Math.random() * DATACOM_WORDS.length)];
    while (w2 === w1) {
      w2 = DATACOM_WORDS[Math.floor(Math.random() * DATACOM_WORDS.length)];
    }
    const slug = `${w1}-${w2}`;
    if (!meta[slug]) return slug;
    attempts++;
  }
  return `share-${Date.now()}`;
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, FILES_DIR),
  filename: (req, file, cb) => {
    const sanitized = path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, `${Date.now()}-${sanitized}`);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 2 * 1024 * 1024 * 1024 } // 2GB
});

// Endpoints
app.get('/api/files', asyncHandler(async (req, res) => {
  const filesList = [];

  for (const slug of Object.keys(metadata)) {
    const info = metadata[slug];
    const ageMs = Date.now() - new Date(info.uploadedAt).getTime();
    if (ageMs > 7 * 24 * 60 * 60 * 1000) {
      await deleteFileBySlug(slug, 'expiration');
    } else {
      const expiresInDays = Math.max(0, (7 - ageMs / (1000 * 60 * 60 * 24))).toFixed(2);
      filesList.push({
        slug,
        name: info.filename,
        size: info.size,
        uploadedAt: info.uploadedAt,
        expiresInDays: parseFloat(expiresInDays)
      });
    }
  }

  res.json(filesList);
}));

app.post('/api/upload', uploadLimiter, upload.single('file'), asyncHandler(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

  // Enforce shared storage quota
  const currentTotal = getTotalStorageUsage();
  if (currentTotal + req.file.size > MAX_STORAGE_QUOTA) {
    try {
      await fs.promises.unlink(req.file.path);
    } catch (e) {}
    logActivity('⚠️', 'WARN', `Upload rejected: Shared quota exceeded (${formatBytes(currentTotal + req.file.size)} > ${formatBytes(MAX_STORAGE_QUOTA)})`);
    return res.status(413).json({
      error: `Shared storage quota exceeded (Max ${formatBytes(MAX_STORAGE_QUOTA)}). Please delete older files.`
    });
  }

  const slug = generateSlug(metadata);
  metadata[slug] = {
    filename: req.file.originalname,
    savedName: req.file.filename,
    size: req.file.size,
    uploadedAt: new Date().toISOString()
  };
  await saveMetadata();

  const protocol = req.headers['x-forwarded-proto'] || req.protocol;
  const host = req.get('host');
  const link = `${protocol}://${host}/share/${slug}`;

  logActivity('📤', 'UPLOAD', `File: "${req.file.originalname}" (${slug}) | Size: ${formatBytes(req.file.size)}`);

  res.json({ success: true, slug, link });
}));

app.get('/download/:slug', asyncHandler(async (req, res) => {
  const info = metadata[req.params.slug];
  if (!info) {
    logActivity('⚠️', 'WARN', `Download attempt for non-existent slug: "${req.params.slug}"`);
    return res.status(404).send('File not found');
  }

  const ageMs = Date.now() - new Date(info.uploadedAt).getTime();
  if (ageMs > 7 * 24 * 60 * 60 * 1000) {
    await deleteFileBySlug(req.params.slug, 'expiration check');
    logActivity('⚠️', 'WARN', `Download attempt for expired slug: "${req.params.slug}"`);
    return res.status(410).send('File expired');
  }

  const filePath = path.join(FILES_DIR, info.savedName);
  if (!fs.existsSync(filePath)) {
    logActivity('❌', 'ERROR', `Physical file missing on download: "${info.filename}" (${req.params.slug})`, true);
    return res.status(404).send('Physical file missing');
  }

  logActivity('📥', 'DOWNLOAD', `File: "${info.filename}" (${req.params.slug}) | Size: ${formatBytes(info.size)}`);

  const stat = await fs.promises.stat(filePath);
  res.attachment(info.filename);

  const range = req.headers.range;
  let readStream;

  if (range) {
    const parts = range.replace(/bytes=/, "").split("-");
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;

    if (isNaN(start) || start >= stat.size || (parts[1] && end >= stat.size) || start > end) {
      res.setHeader('Content-Range', `bytes */${stat.size}`);
      return res.status(416).send('Requested Range Not Satisfiable');
    }

    const chunksize = (end - start) + 1;
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Length', chunksize);
    if (req.method === 'HEAD') return res.end();
    readStream = fs.createReadStream(filePath, { start, end });
  } else {
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Length', stat.size);
    if (req.method === 'HEAD') return res.end();
    readStream = fs.createReadStream(filePath);
  }

  const throttle = new ThrottleTransform(DOWNLOAD_RATE_LIMIT);
  pipeline(readStream, throttle, res, (err) => {
    if (err && err.code !== 'ERR_STREAM_PREMATURE_CLOSE') {
      logActivity('❌', 'ERROR', `Stream pipeline error: ${err.message}`, true);
    }
  });
}));

app.delete('/api/files/:slug', asyncHandler(async (req, res) => {
  const deleted = await deleteFileBySlug(req.params.slug, 'user request');
  if (!deleted) return res.status(404).json({ error: 'File not found' });
  res.json({ success: true });
}));

// Route to log client-side events like Copy Link
app.post('/api/log-event', logLimiter, (req, res) => {
  const { event, details } = req.body || {};
  if (typeof event !== 'string' || typeof details !== 'string') {
    return res.status(400).json({ error: 'Invalid log payload' });
  }
  // Sanitize: strip newlines & control chars to prevent log spoofing, limit length
  const sanitizedDetails = details.replace(/[\r\n\x00-\x1f\x7f]/g, ' ').slice(0, 200).trim();
  if (event === 'COPY') {
    logActivity('🔗', 'COPY', sanitizedDetails);
  }
  res.json({ success: true });
});

app.get('/share/:slug', (req, res) => {
  const indexPath = path.join(__dirname, 'public/index.html');
  if (fs.existsSync(indexPath)) {
    return res.sendFile(indexPath);
  }
  res.type('html').send('<!DOCTYPE html><html><body>Fileshare</body></html>');
});

app.use(express.static(path.join(__dirname, 'public')));

app.use((err, req, res, next) => {
  logActivity('❌', 'ERROR', `${err.message || err}`, true);
  const status = err.status || err.statusCode || (err.code === 'LIMIT_FILE_SIZE' ? 413 : 500);
  res.status(status).json({ error: err.message || 'Internal server error' });
});

// Retention background task
async function purgeExpiredFiles() {
  const now = Date.now();
  const SevenDaysMs = 7 * 24 * 60 * 60 * 1000;
  let changed = false;

  for (const slug of Object.keys(metadata)) {
    const info = metadata[slug];
    const ageMs = now - new Date(info.uploadedAt).getTime();
    if (ageMs > SevenDaysMs) {
      logActivity('🧹', 'PURGE', `Expired file: "${info.filename}" (${slug})`);
      const filePath = path.join(FILES_DIR, info.savedName);
      try {
        await fs.promises.unlink(filePath);
      } catch (e) {
        if (e.code !== 'ENOENT') {
          logActivity('❌', 'ERROR', `Failed to delete physical file ${filePath}: ${e.message}`, true);
          continue; // skip metadata deletion on unlink error
        }
      }
      delete metadata[slug];
      changed = true;
    }
  }

  if (changed) {
    await saveMetadata();
  }
}

// Run cleanup on startup and then hourly
purgeExpiredFiles().catch(console.error);
setInterval(() => {
  purgeExpiredFiles().catch(console.error);
}, 60 * 60 * 1000).unref();

app.purgeExpiredFiles = purgeExpiredFiles;

if (require.main === module) {
  app.listen(3000, () => {
    const rateDesc = DOWNLOAD_RATE_LIMIT ? `${formatBytes(DOWNLOAD_RATE_LIMIT)}/s` : 'unlimited';
    logActivity('🚀', 'START', `FileShare server successfully running on port 3000 (throttle: ${rateDesc})`);
  });
}

module.exports = app;
