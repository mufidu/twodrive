const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');

const app = express();
app.use(express.json());

const FILES_DIR = path.join(__dirname, 'shared_files');
if (!fs.existsSync(FILES_DIR)) {
  fs.mkdirSync(FILES_DIR, { recursive: true });
}

const METADATA_PATH = path.join(__dirname, 'metadata.json');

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
    console.error('Failed to read/parse metadata.json:', e);
    throw e;
  }
}

let metadata = loadMetadata();
app.metadata = metadata;

async function saveMetadata() {
  const tmpPath = `${METADATA_PATH}.${Date.now()}_${Math.random().toString(36).slice(2)}.tmp`;
  await fs.promises.writeFile(tmpPath, JSON.stringify(metadata, null, 2), 'utf8');
  await fs.promises.rename(tmpPath, METADATA_PATH);
}
app.saveMetadata = saveMetadata;

async function deleteFileBySlug(slug) {
  const info = metadata[slug];
  if (!info) return false;
  const filePath = path.join(FILES_DIR, info.savedName);
  try {
    await fs.promises.unlink(filePath);
  } catch (e) {
    if (e.code !== 'ENOENT') {
      console.error(`Failed to delete physical file ${filePath}:`, e);
      throw e; // prevent deleting metadata entry
    }
  }
  delete metadata[slug];
  await saveMetadata();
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

// Multer config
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
      await deleteFileBySlug(slug);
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

app.post('/api/upload', upload.single('file'), asyncHandler(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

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

  res.json({ success: true, slug, link });
}));

app.get('/download/:slug', asyncHandler(async (req, res) => {
  const info = metadata[req.params.slug];
  if (!info) return res.status(404).send('File not found');

  const ageMs = Date.now() - new Date(info.uploadedAt).getTime();
  if (ageMs > 7 * 24 * 60 * 60 * 1000) {
    await deleteFileBySlug(req.params.slug);
    return res.status(410).send('File expired');
  }

  const filePath = path.join(FILES_DIR, info.savedName);
  if (!fs.existsSync(filePath)) return res.status(404).send('Physical file missing');

  res.download(filePath, info.filename);
}));

app.delete('/api/files/:slug', asyncHandler(async (req, res) => {
  const deleted = await deleteFileBySlug(req.params.slug);
  if (!deleted) return res.status(404).json({ error: 'File not found' });

  res.json({ success: true });
}));

app.get('/share/:slug', (req, res) => {
  const indexPath = path.join(__dirname, 'public/index.html');
  if (fs.existsSync(indexPath)) {
    return res.sendFile(indexPath);
  }
  res.type('html').send('<!DOCTYPE html><html><body>Fileshare</body></html>');
});


app.use(express.static(path.join(__dirname, 'public')));

app.use((err, req, res, next) => {
  console.error(err);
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
      console.log(`Purging expired file: ${info.filename} (${slug})`);
      const filePath = path.join(FILES_DIR, info.savedName);
      try {
        await fs.promises.unlink(filePath);
      } catch (e) {
        if (e.code !== 'ENOENT') {
          console.error(`Failed to delete physical file ${filePath}:`, e);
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

// Export helper for tests
app.purgeExpiredFiles = purgeExpiredFiles;

if (require.main === module) {
  app.listen(3000, () => {
    console.log('Server running on port 3000');
  });
}

module.exports = app;






