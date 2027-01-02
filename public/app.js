const dropZone = document.getElementById('drop-zone');
const fileInput = document.getElementById('file-input');
const chooseFiles = document.getElementById('choose-files');
const progressCard = document.getElementById('progress-card');
const progressList = document.getElementById('progress-list');
const fileList = document.getElementById('file-list');
const fileCount = document.getElementById('file-count');
const toastContainer = document.getElementById('toast-container');
const workspace = document.getElementById('workspace');
const themeToggle = document.getElementById('theme-toggle');

const focusCard = document.getElementById('focus-card');
const focusDetails = document.getElementById('focus-details');
const focusName = document.getElementById('focus-name');
const focusSize = document.getElementById('focus-size');
const focusExpiry = document.getElementById('focus-expiry');
const focusDownload = document.getElementById('focus-download');
const focusClear = document.getElementById('focus-clear');
const focusError = document.getElementById('focus-error');
const focusErrorText = document.getElementById('focus-error-text');
const focusErrorClear = document.getElementById('focus-error-clear');
const focusActions = document.getElementById('focus-actions');

const CHUNK_SIZE = 8 * 1024 * 1024;
const THEME_KEY = 'twodrive-theme';

function readStoredTheme() {
  try {
    return localStorage.getItem(THEME_KEY);
  } catch (e) {
    return null;
  }
}

function applyTheme(theme, persist = false) {
  const dark = theme === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  themeToggle.textContent = dark ? 'Light theme' : 'Dark theme';
  themeToggle.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
  if (persist) {
    try {
      localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light');
    } catch (e) {}
  }
}

const storedTheme = readStoredTheme();
const initialTheme = storedTheme === 'dark' || storedTheme === 'light'
  ? storedTheme
  : (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
applyTheme(initialTheme);
themeToggle.addEventListener('click', () => {
  applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark', true);
});

// Check URL pathname for a focused share link (/share/:slug)
function decodeSlug(value) {
  try {
    return decodeURIComponent(value);
  } catch (e) {
    return value;
  }
}

const pathParts = window.location.pathname.split('/');
const activeSlug = (pathParts[1] === 'share' && pathParts[2]) ? decodeSlug(pathParts[2]) : null;
if (activeSlug) {
  workspace.hidden = true;
}

// Initialize page
window.addEventListener('DOMContentLoaded', () => {
  loadFiles();
  if (activeSlug) {
    loadFocusedFile(activeSlug);
  }
});

function showToast(message) {
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.textContent = message;
  toastContainer.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    setTimeout(() => toast.remove(), 300);
  }, 3500);
}

function formatBytes(bytes, decimals = 2) {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
}

function renderFileState(message) {
  fileList.replaceChildren();
  const item = document.createElement('li');
  item.className = 'state-row';
  item.textContent = message;
  fileList.appendChild(item);
}

function renderFiles(files) {
  fileCount.textContent = files.length === 1 ? '1 file' : `${files.length} files`;
  if (files.length === 0) {
    renderFileState('No active files yet. Upload one to get a share link.');
    return;
  }

  fileList.replaceChildren();
  files.forEach((file) => {
    const link = `${window.location.origin}/share/${encodeURIComponent(file.slug)}`;
    const row = document.createElement('li');
    row.className = 'file-row';

    const info = document.createElement('div');
    info.className = 'file-info';

    const name = document.createElement('p');
    name.className = 'file-name';
    name.title = file.name;
    name.textContent = file.name;

    const meta = document.createElement('p');
    meta.className = 'file-meta';
    const size = document.createElement('span');
    size.textContent = formatBytes(file.size);
    const expiry = document.createElement('span');
    expiry.textContent = `Expires in ${file.expiresInDays} days`;
    meta.append(size, expiry);
    info.append(name, meta);

    const actions = document.createElement('div');
    actions.className = 'file-actions';

    const copyButton = document.createElement('button');
    copyButton.type = 'button';
    copyButton.className = 'btn btn-secondary';
    copyButton.textContent = 'Copy link';
    copyButton.setAttribute('aria-label', `Copy link for ${file.name}`);
    copyButton.addEventListener('click', () => copyLink(link, file.name));

    const download = document.createElement('a');
    download.className = 'btn btn-secondary';
    download.href = `/download/${encodeURIComponent(file.slug)}`;
    download.setAttribute('download', file.name);
    download.setAttribute('aria-label', `Download ${file.name}`);
    download.textContent = 'Download';

    const deleteButton = document.createElement('button');
    deleteButton.type = 'button';
    deleteButton.className = 'btn btn-danger';
    deleteButton.textContent = 'Delete';
    deleteButton.setAttribute('aria-label', `Delete ${file.name}`);
    deleteButton.addEventListener('click', () => deleteFile(file.slug, file.name));

    actions.append(copyButton, download, deleteButton);
    row.append(info, actions);
    fileList.appendChild(row);
  });
}

// Load all active files
async function loadFiles() {
  try {
    const res = await fetch('/api/files', { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`Request failed with ${res.status}`);
    const files = await res.json();
    if (!Array.isArray(files)) throw new Error('Unexpected response');
    renderFiles(files);
  } catch (e) {
    fileCount.textContent = '';
    renderFileState('Could not load active files. Check your connection, then reload the page.');
  }
}

function showDashboard() {
  focusCard.hidden = true;
  workspace.hidden = false;
  if (window.location.pathname !== '/') {
    window.history.pushState({}, '', '/');
  }
}

function showFocusUnavailable(message) {
  workspace.hidden = true;
  focusCard.hidden = false;
  focusDetails.hidden = true;
  focusActions.hidden = true;
  focusErrorText.textContent = message;
  focusError.hidden = false;
}

// Load the focused single-file view
async function loadFocusedFile(slug) {
  workspace.hidden = true;
  try {
    const res = await fetch('/api/files', { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`Request failed with ${res.status}`);
    const files = await res.json();
    const file = Array.isArray(files) ? files.find((item) => item.slug === slug) : null;
    if (!file) {
      showFocusUnavailable('This link is unavailable. The file may have expired or been deleted.');
      return;
    }
    workspace.hidden = true;
    focusCard.hidden = false;
    focusError.hidden = true;
    focusDetails.hidden = false;
    focusActions.hidden = false;
    focusName.textContent = file.name;
    focusSize.textContent = formatBytes(file.size);
    focusExpiry.textContent = `${file.expiresInDays} days`;
    focusDownload.href = `/download/${encodeURIComponent(file.slug)}`;
    focusDownload.setAttribute('aria-label', `Download ${file.name}`);
  } catch (e) {
    showFocusUnavailable('Could not load this shared file. Check your connection, then reload the page.');
  }
}

focusClear.addEventListener('click', showDashboard);
focusErrorClear.addEventListener('click', showDashboard);

window.addEventListener('popstate', () => {
  const parts = window.location.pathname.split('/');
  if (parts[1] === 'share' && parts[2]) {
    loadFocusedFile(decodeSlug(parts[2]));
  } else {
    focusCard.hidden = true;
    workspace.hidden = false;
  }
});

async function writeClipboard(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {}
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '0';
  area.style.left = '0';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.focus();
  area.select();
  area.setSelectionRange(0, area.value.length);
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch (e) {}
  area.remove();
  return copied;
}

window.copyLink = async function(link, filename) {
  const copied = await writeClipboard(link);
  if (!copied) {
    showToast('Could not copy the link. Open the file page and copy the address instead.');
    return;
  }
  showToast('Share link copied.');
  fetch('/api/log-event', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ event: 'COPY', details: `Link for "${filename}" copied` })
  }).catch(() => {});
};

window.deleteFile = async function(slug, filename) {
  if (!confirm(`Delete "${filename}"? This removes the file and its share link.`)) return;
  try {
    const res = await fetch(`/api/files/${encodeURIComponent(slug)}`, { method: 'DELETE' });
    let data = {};
    try {
      data = await res.json();
    } catch (e) {}
    if (!res.ok || !data.success) throw new Error(data.error || `Request failed with ${res.status}`);
    showToast(`Deleted ${filename}.`);
    await loadFiles();
  } catch (e) {
    showToast(`Could not delete ${filename}. ${e.message || 'Try again.'}`);
  }
};

// Drag and drop events
['dragenter', 'dragover'].forEach((eventName) => {
  dropZone.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropZone.classList.add('dragover');
  }, false);
});

['dragleave', 'drop'].forEach((eventName) => {
  dropZone.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropZone.classList.remove('dragover');
  }, false);
});

dropZone.addEventListener('drop', (event) => {
  handleFiles(event.dataTransfer.files);
});

const PASTE_EXTENSIONS = {
  'image/jpeg': 'jpg',
  'image/svg+xml': 'svg',
  'image/x-icon': 'ico',
  'image/vnd.microsoft.icon': 'ico'
};

function extensionForType(type) {
  const known = PASTE_EXTENSIONS[type];
  if (known) return known;
  const subtype = (type || '').split('/')[1] || '';
  const cleaned = subtype.split('+')[0].replace(/[^a-z0-9]/gi, '').toLowerCase();
  return cleaned || 'png';
}

function pastedImageName(file, index, total, now) {
  const pad = (value) => String(value).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const suffix = total > 1 ? `-${index + 1}` : '';
  return `pasted-${stamp}${suffix}.${extensionForType(file.type)}`;
}

function isImageFile(file) {
  return Boolean(file) && typeof file.type === 'string' && file.type.startsWith('image/');
}

function clipboardImages(clipboardData) {
  if (!clipboardData) return [];
  const images = [];
  const items = clipboardData.items ? [...clipboardData.items] : [];
  for (const item of items) {
    if (item.kind !== 'file') continue;
    let file = null;
    try {
      file = item.getAsFile();
    } catch (e) {}
    if (isImageFile(file)) images.push(file);
  }
  if (images.length === 0 && clipboardData.files) {
    for (const file of [...clipboardData.files]) {
      if (isImageFile(file)) images.push(file);
    }
  }
  return images;
}

document.addEventListener('paste', (event) => {
  if (workspace.hidden) return;
  const images = clipboardImages(event.clipboardData);
  if (images.length === 0) return;
  event.preventDefault();
  const now = new Date();
  const files = images.map((image, index) => new File(
    [image],
    pastedImageName(image, index, images.length, now),
    { type: image.type }
  ));
  handleFiles(files);
});

chooseFiles.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  handleFiles(fileInput.files);
  fileInput.value = '';
});

async function handleFiles(files) {
  for (const file of [...files]) {
    await uploadFile(file);
  }
}

function xhrUpload(method, url, body, headers, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    Object.entries(headers || {}).forEach(([name, value]) => xhr.setRequestHeader(name, value));
    xhr.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) onProgress(event.loaded, event.total);
    });
    xhr.addEventListener('load', () => {
      let data = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch (e) {}
      resolve({ status: xhr.status, data });
    });
    xhr.addEventListener('error', () => reject(new Error('Network error')));
    xhr.addEventListener('abort', () => reject(new Error('Upload aborted')));
    xhr.send(body);
  });
}

async function uploadSingle(file, onProgress) {
  const res = await xhrUpload(
    'POST',
    '/api/upload',
    file,
    {
      'X-File-Name': encodeURIComponent(file.name),
      'Content-Type': file.type || 'application/octet-stream'
    },
    (loaded) => onProgress(loaded, file.size)
  );
  if (res.status !== 200 || !res.data?.success) {
    throw new Error(res.data?.error || `Upload failed (${res.status})`);
  }
  return res.data;
}

async function uploadMultipart(file, onProgress) {
  const init = await fetch('/api/upload/init', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      filename: file.name,
      size: file.size,
      contentType: file.type || 'application/octet-stream'
    })
  });
  let session = null;
  try {
    session = await init.json();
  } catch (e) {}
  if (!init.ok || !session?.success) {
    throw new Error(session?.error || `Could not start upload (${init.status})`);
  }

  const { uploadId, partSize } = session;
  const parts = [];
  let offset = 0;
  let partNumber = 1;
  try {
    while (offset < file.size) {
      const end = Math.min(offset + partSize, file.size);
      const chunk = file.slice(offset, end);
      const res = await xhrUpload(
        'PUT',
        `/api/upload/${encodeURIComponent(uploadId)}/parts/${partNumber}`,
        chunk,
        { 'Content-Type': 'application/octet-stream' },
        (loaded) => onProgress(offset + loaded, file.size)
      );
      if (res.status !== 200 || !res.data?.success) {
        throw new Error(res.data?.error || `Upload failed (${res.status})`);
      }
      parts.push({ partNumber: res.data.partNumber, etag: res.data.etag });
      offset = end;
      partNumber += 1;
      onProgress(offset, file.size);
    }
    const complete = await fetch(`/api/upload/${encodeURIComponent(uploadId)}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parts })
    });
    let result = null;
    try {
      result = await complete.json();
    } catch (e) {}
    if (!complete.ok || !result?.success) {
      throw new Error(result?.error || `Could not finish upload (${complete.status})`);
    }
    return result;
  } catch (error) {
    fetch(`/api/upload/${encodeURIComponent(uploadId)}`, { method: 'DELETE' }).catch(() => {});
    throw error;
  }
}

async function uploadFile(file) {
  progressCard.hidden = false;

  const progressItem = document.createElement('div');
  progressItem.className = 'progress-item';

  const progressInfo = document.createElement('div');
  progressInfo.className = 'progress-info';

  const nameSpan = document.createElement('span');
  nameSpan.className = 'mono-text';
  nameSpan.textContent = file.name;

  const pctSpan = document.createElement('span');
  pctSpan.className = 'pct';
  pctSpan.textContent = '0%';

  progressInfo.append(nameSpan, pctSpan);

  const barBg = document.createElement('div');
  barBg.className = 'progress-bar-bg';
  const bar = document.createElement('div');
  bar.className = 'progress-bar-fill';
  barBg.appendChild(bar);

  progressItem.append(progressInfo, barBg);
  progressList.appendChild(progressItem);

  const updateProgress = (loaded, total) => {
    const percent = total > 0 ? Math.min(100, Math.round((loaded * 100) / total)) : 100;
    bar.style.width = `${percent}%`;
    pctSpan.textContent = `${percent}%`;
  };

  try {
    if (file.size <= CHUNK_SIZE) {
      await uploadSingle(file, updateProgress);
    } else {
      await uploadMultipart(file, updateProgress);
    }
    updateProgress(file.size, file.size);
    pctSpan.className = 'pct upload-ok';
    pctSpan.textContent = 'Uploaded';
    showToast(`Uploaded ${file.name}.`);
    loadFiles();
    setTimeout(() => {
      progressItem.remove();
      if (progressList.children.length === 0) {
        progressCard.hidden = true;
      }
    }, 2500);
  } catch (error) {
    pctSpan.className = 'pct upload-error';
    pctSpan.textContent = 'Error';
    showToast(`Could not upload ${file.name}. ${error.message || 'Try again.'}`);
  }
}
