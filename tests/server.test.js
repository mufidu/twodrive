process.env.NODE_ENV = 'test';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('fs');
const path = require('path');

test('Server starts and responds with 404 for unknown route', async (t) => {
  // Import and start server
  const app = require('../server.js');
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const port = server.address().port;

  try {
    const res = await new Promise((resolve, reject) => {
      http.get(`http://localhost:${port}/non-existent-route`, (res) => {
        resolve(res.statusCode);
      }).on('error', reject);
    });
    assert.strictEqual(res, 404);
  } finally {
    server.close();
  }
});

test('API Upload and Retrieval lifecycle', async (t) => {
  const app = require('../server.js');
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const port = server.address().port;

  Object.keys(app.metadata).forEach(k => delete app.metadata[k]);
  await app.saveMetadata();

  try {
    // 1. Check list of files initially empty
    let listRes = await fetch(`http://localhost:${port}/api/files`).then(r => r.json());
    assert.deepStrictEqual(listRes, []);

    // 2. Mock a file upload
    const boundary = '----WebKitFormBoundary7MA4YWxkTrZu0gW';
    const body = [
      `--${boundary}`,
      'Content-Disposition: form-data; name="file"; filename="test.txt"',
      'Content-Type: text/plain',
      '',
      'hello datacom world',
      `--${boundary}--`,
      ''
    ].join('\r\n');

    const uploadRes = await fetch(`http://localhost:${port}/api/upload`, {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/form-data; boundary=${boundary}`
      },
      body: body
    }).then(r => r.json());

    assert.strictEqual(uploadRes.success, true);
    assert.ok(uploadRes.slug);
    const parts = uploadRes.slug.split('-');
    assert.ok(parts.length >= 2);
    assert.notStrictEqual(parts[0], parts[1]);
    assert.ok(uploadRes.link.includes(`/share/${uploadRes.slug}`));

    // 3. Check list of files contains the uploaded file
    listRes = await fetch(`http://localhost:${port}/api/files`).then(r => r.json());
    assert.strictEqual(listRes.length, 1);
    assert.strictEqual(listRes[0].slug, uploadRes.slug);
    assert.strictEqual(listRes[0].name, 'test.txt');

    // 4. Download file
    const downloadRes = await fetch(`http://localhost:${port}/download/${uploadRes.slug}`).then(r => r.text());
    assert.strictEqual(downloadRes, 'hello datacom world');

    // 5. Delete file
    const deleteRes = await fetch(`http://localhost:${port}/api/files/${uploadRes.slug}`, {
      method: 'DELETE'
    }).then(r => r.json());
    assert.strictEqual(deleteRes.success, true);

    // 6. Check list empty again
    listRes = await fetch(`http://localhost:${port}/api/files`).then(r => r.json());
    assert.deepStrictEqual(listRes, []);
  } finally {
    server.close();
    Object.keys(app.metadata).forEach(k => delete app.metadata[k]);
    await app.saveMetadata();
    const sharedDir = path.join(__dirname, '../shared_files_test');
    if (fs.existsSync(sharedDir)) {
      fs.readdirSync(sharedDir).forEach(f => fs.unlinkSync(path.join(sharedDir, f)));
    }
  }
});

test('Sanitizes uploaded filename and handles expired files', async (t) => {
  const app = require('../server.js');
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const port = server.address().port;

  Object.keys(app.metadata).forEach(k => delete app.metadata[k]);
  await app.saveMetadata();

  try {
    // Upload file with special characters in name
    const boundary = '----WebKitFormBoundary7MA4YWxkTrZu0gW';
    const body = [
      `--${boundary}`,
      'Content-Disposition: form-data; name="file"; filename="../../dangerous name#1.txt"',
      'Content-Type: text/plain',
      '',
      'sanitized file content',
      `--${boundary}--`,
      ''
    ].join('\r\n');

    const uploadRes = await fetch(`http://localhost:${port}/api/upload`, {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/form-data; boundary=${boundary}`
      },
      body: body
    }).then(r => r.json());

    assert.strictEqual(uploadRes.success, true);
    const slug = uploadRes.slug;

    // Check saved name in app.metadata was sanitized
    assert.ok(app.metadata[slug].savedName.includes('dangerous_name_1.txt'));

    // Manually expire the entry in metadata (8 days old)
    app.metadata[slug].uploadedAt = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
    await app.saveMetadata();

    // Trying to download expired file returns 410 (Gone)
    const downloadRes = await fetch(`http://localhost:${port}/download/${slug}`);
    assert.strictEqual(downloadRes.status, 410);

    // /api/files should filter out expired files and list should be empty
    const listRes = await fetch(`http://localhost:${port}/api/files`).then(r => r.json());
    assert.deepStrictEqual(listRes, []);
  } finally {
    server.close();
    Object.keys(app.metadata).forEach(k => delete app.metadata[k]);
    await app.saveMetadata();
    const sharedDir = path.join(__dirname, '../shared_files_test');
    if (fs.existsSync(sharedDir)) {
      fs.readdirSync(sharedDir).forEach(f => fs.unlinkSync(path.join(sharedDir, f)));
    }
  }
});

test('GET /share/:slug returns 200 OK', async (t) => {
  const app = require('../server.js');
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const port = server.address().port;

  Object.keys(app.metadata).forEach(k => delete app.metadata[k]);
  await app.saveMetadata();

  try {
    const res = await fetch(`http://localhost:${port}/share/test-slug`);
    assert.strictEqual(res.status, 200);
  } finally {
    server.close();
  }
});

test('Auto-cleanup deletes files older than 7 days', async (t) => {
  const app = require('../server.js');
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));

  Object.keys(app.metadata).forEach(k => delete app.metadata[k]);
  await app.saveMetadata();

  try {
    // 1. Create a mock metadata file with one expired file (8 days old)
    const meta = {
      'expired-slug': {
        filename: 'expired.txt',
        savedName: 'expired.txt',
        size: 11,
        uploadedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString()
      },
      'fresh-slug': {
        filename: 'fresh.txt',
        savedName: 'fresh.txt',
        size: 9,
        uploadedAt: new Date().toISOString()
      }
    };
    Object.assign(app.metadata, meta);
    fs.writeFileSync(path.join(__dirname, '../metadata.test.json'), JSON.stringify(app.metadata, null, 2));

    // Create physical files
    const sharedDir = path.join(__dirname, '../shared_files_test');
    if (!fs.existsSync(sharedDir)) fs.mkdirSync(sharedDir, { recursive: true });
    fs.writeFileSync(path.join(sharedDir, 'expired.txt'), 'old payload');
    fs.writeFileSync(path.join(sharedDir, 'fresh.txt'), 'new payload');

    // 2. Trigger the purge logic manually (exported from server.js)
    const { purgeExpiredFiles } = require('../server.js');
    await purgeExpiredFiles();

    // 3. Verify expired file was deleted, and fresh file remains
    const updatedMeta = JSON.parse(fs.readFileSync(path.join(__dirname, '../metadata.test.json'), 'utf8'));
    assert.strictEqual(updatedMeta['expired-slug'], undefined);
    assert.ok(updatedMeta['fresh-slug']);
    assert.strictEqual(fs.existsSync(path.join(sharedDir, 'expired.txt')), false);
    assert.strictEqual(fs.existsSync(path.join(sharedDir, 'fresh.txt')), true);

  } finally {
    server.close();
    const metaFile = path.join(__dirname, '../metadata.test.json');
    if (fs.existsSync(metaFile)) fs.unlinkSync(metaFile);
    const sharedDir = path.join(__dirname, '../shared_files_test');
    if (fs.existsSync(sharedDir)) {
      fs.readdirSync(sharedDir).forEach(f => {
        try { fs.unlinkSync(path.join(sharedDir, f)); } catch(e){}
      });
    }
  }
});

test('Download supports byte-range requests', async (t) => {
  const app = require('../server.js');
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const port = server.address().port;

  Object.keys(app.metadata).forEach(k => delete app.metadata[k]);
  await app.saveMetadata();

  try {
    const sharedDir = path.join(__dirname, '../shared_files_test');
    if (!fs.existsSync(sharedDir)) fs.mkdirSync(sharedDir, { recursive: true });
    fs.writeFileSync(path.join(sharedDir, 'range-test.txt'), '0123456789abcdef');

    app.metadata['range-slug'] = {
      filename: 'range-test.txt',
      savedName: 'range-test.txt',
      size: 16,
      uploadedAt: new Date().toISOString()
    };
    await app.saveMetadata();

    const res = await fetch(`http://localhost:${port}/download/range-slug`, {
      headers: { Range: 'bytes=0-9' }
    });
    assert.strictEqual(res.status, 206);
    assert.strictEqual(res.headers.get('content-range'), 'bytes 0-9/16');
    const text = await res.text();
    assert.strictEqual(text, '0123456789');
  } finally {
    server.close();
    const metaFile = path.join(__dirname, '../metadata.test.json');
    if (fs.existsSync(metaFile)) fs.unlinkSync(metaFile);
    const sharedDir = path.join(__dirname, '../shared_files_test');
    if (fs.existsSync(sharedDir)) {
      fs.readdirSync(sharedDir).forEach(f => {
        try { fs.unlinkSync(path.join(sharedDir, f)); } catch(e){}
      });
    }
  }
});

test('Security headers are present', async (t) => {
  const app = require('../server.js');
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const port = server.address().port;

  try {
    const res = await fetch(`http://localhost:${port}/share/test-slug`);
    assert.strictEqual(res.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(res.headers.get('content-security-policy'));
  } finally {
    server.close();
  }
});

test('Enforces shared storage quota on upload', async (t) => {
  const app = require('../server.js');
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const port = server.address().port;

  Object.keys(app.metadata).forEach(k => delete app.metadata[k]);
  // Mock an existing file consuming almost full quota (10GB)
  app.metadata['big-file'] = {
    filename: 'big.iso',
    savedName: 'big.iso',
    size: 10 * 1024 * 1024 * 1024 - 10,
    uploadedAt: new Date().toISOString()
  };
  await app.saveMetadata();

  try {
    const boundary = '----WebKitFormBoundary7MA4YWxkTrZu0gW';
    const body = [
      `--${boundary}`,
      'Content-Disposition: form-data; name="file"; filename="overflow.txt"',
      'Content-Type: text/plain',
      '',
      'This payload is 26 bytes and will overflow the remaining 10 bytes quota',
      `--${boundary}--`,
      ''
    ].join('\r\n');

    const res = await fetch(`http://localhost:${port}/api/upload`, {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/form-data; boundary=${boundary}`
      },
      body: body
    });

    assert.strictEqual(res.status, 413);
    const data = await res.json();
    assert.ok(data.error.includes('Shared storage quota exceeded'));
  } finally {
    server.close();
    Object.keys(app.metadata).forEach(k => delete app.metadata[k]);
    await app.saveMetadata();
  }
});

test('Validates and sanitizes log event endpoint', async (t) => {
  const app = require('../server.js');
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const port = server.address().port;

  try {
    // 1. Invalid payload format
    const badRes = await fetch(`http://localhost:${port}/api/log-event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 123, details: {} })
    });
    assert.strictEqual(badRes.status, 400);

    // 2. Valid payload with CRLF injection attempt
    const goodRes = await fetch(`http://localhost:${port}/api/log-event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'COPY', details: "Link copied\nFAKE_LOG_ENTRY" })
    });
    assert.strictEqual(goodRes.status, 200);
    const data = await goodRes.json();
    assert.strictEqual(data.success, true);
  } finally {
    server.close();
  }
});







