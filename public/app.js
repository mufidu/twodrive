const dropZone = document.getElementById('drop-zone');
const fileInput = document.getElementById('file-input');
const progressCard = document.getElementById('progress-card');
const progressList = document.getElementById('progress-list');
const filesBody = document.getElementById('files-body');
const toastContainer = document.getElementById('toast-container');

const focusCard = document.getElementById('focus-card');
const focusName = document.getElementById('focus-name');
const focusSize = document.getElementById('focus-size');
const focusExpiry = document.getElementById('focus-expiry');
const focusDownload = document.getElementById('focus-download');
const focusClear = document.getElementById('focus-clear');

const CHUNK_SIZE = 8 * 1024 * 1024;

// Check URL pathname for specific file pre-focus (/share/:slug)
const pathParts = window.location.pathname.split('/');
const activeSlug = (pathParts[1] === 'share' && pathParts[2]) ? pathParts[2] : null;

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
  }, 3000);
}

function formatBytes(bytes, decimals = 2) {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
}

// Load All Files
async function loadFiles() {
  try {
    const res = await fetch('/api/files');
    const files = await res.json();
    if (files.length === 0) {
      filesBody.innerHTML = `<tr><td colspan="4" class="empty-state">No files currently shared.</td></tr>`;
      return;
    }

    filesBody.innerHTML = '';
    files.forEach(file => {
      const link = `${window.location.origin}/share/${encodeURIComponent(file.slug)}`;
      const tr = document.createElement('tr');

      const tdName = document.createElement('td');
      tdName.className = 'mono-text file-name';
      tdName.title = file.name;
      tdName.textContent = file.name;

      const tdSize = document.createElement('td');
      tdSize.className = 'meta-text';
      tdSize.textContent = formatBytes(file.size);

      const tdExpiry = document.createElement('td');
      tdExpiry.className = 'expiry-text';
      tdExpiry.textContent = `${file.expiresInDays} days`;

      const tdActions = document.createElement('td');
      const divActions = document.createElement('div');
      divActions.className = 'actions-container';

      const btnCopy = document.createElement('button');
      btnCopy.className = 'btn btn-secondary btn-icon';
      btnCopy.innerHTML = '<span class="btn-emoji">🔗</span><span class="btn-text">Copy Link</span>';
      btnCopy.addEventListener('click', () => copyLink(link, file.name));

      const aDownload = document.createElement('a');
      aDownload.className = 'btn btn-primary btn-icon';
      aDownload.href = `/download/${encodeURIComponent(file.slug)}`;
      aDownload.innerHTML = '<span class="btn-emoji">📥</span><span class="btn-text">Download</span>';

      const btnDelete = document.createElement('button');
      btnDelete.className = 'btn btn-danger btn-icon';
      btnDelete.innerHTML = '<span class="btn-emoji">🗑️</span><span class="btn-text">Delete</span>';
      btnDelete.addEventListener('click', () => deleteFile(file.slug));

      divActions.appendChild(btnCopy);
      divActions.appendChild(aDownload);
      divActions.appendChild(btnDelete);
      tdActions.appendChild(divActions);

      tr.appendChild(tdName);
      tr.appendChild(tdSize);
      tr.appendChild(tdExpiry);
      tr.appendChild(tdActions);

      filesBody.appendChild(tr);
    });
  } catch (e) {
    filesBody.innerHTML = `<tr><td colspan="4" class="empty-state">Error loading dashboard files.</td></tr>`;
  }
}

// Load focused single file card
async function loadFocusedFile(slug) {
  try {
    const res = await fetch('/api/files');
    const files = await res.json();
    const file = files.find(f => f.slug === slug);
    if (file) {
      focusName.textContent = file.name;
      focusSize.textContent = formatBytes(file.size);
      focusExpiry.textContent = `Expires in ${file.expiresInDays} days`;
      focusDownload.href = `/download/${file.slug}`;
      focusCard.classList.remove('hidden');
      // Hide upload drops zone on specific focus view by default
      dropZone.classList.add('hidden');
    } else {
      showToast('Shared file link not found or expired.');
    }
  } catch (e) {
    showToast('Could not fetch shared file details.');
  }
}

focusClear.addEventListener('click', () => {
  focusCard.classList.add('hidden');
  dropZone.classList.remove('hidden');
  window.history.pushState({}, '', '/');
});

window.copyLink = function(link, filename) {
  navigator.clipboard.writeText(link);
  showToast('Copied shareable link to clipboard!');
  
  // Log event to backend
  fetch('/api/log-event', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ event: 'COPY', details: `Link for "${filename}" copied` })
  }).catch(console.error);
};

window.deleteFile = async function(slug) {
  if (!confirm('Are you sure you want to delete this file?')) return;
  try {
    const res = await fetch(`/api/files/${slug}`, { method: 'DELETE' });
    const data = await res.json();
    if (data.success) {
      showToast('File deleted successfully.');
      loadFiles();
      if (activeSlug === slug) {
        focusCard.classList.add('hidden');
        dropZone.classList.remove('hidden');
        window.history.pushState({}, '', '/');
      }
    }
  } catch (e) {
    showToast('Could not delete file.');
  }
};

// Drag and Drop Events
['dragenter', 'dragover'].forEach(eventName => {
  dropZone.addEventListener(eventName, (e) => {
    e.preventDefault();
    dropZone.classList.add('dragover');
  }, false);
});

['dragleave', 'drop'].forEach(eventName => {
  dropZone.addEventListener(eventName, (e) => {
    e.preventDefault();
    dropZone.classList.remove('dragover');
  }, false);
});

dropZone.addEventListener('drop', (e) => {
  const dt = e.dataTransfer;
  const files = dt.files;
  handleFiles(files);
});

dropZone.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => handleFiles(fileInput.files));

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
  progressCard.classList.remove('hidden');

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

  progressInfo.appendChild(nameSpan);
  progressInfo.appendChild(pctSpan);

  const barBg = document.createElement('div');
  barBg.className = 'progress-bar-bg';
  const bar = document.createElement('div');
  bar.className = 'progress-bar-fill';
  barBg.appendChild(bar);

  progressItem.appendChild(progressInfo);
  progressItem.appendChild(barBg);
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
    pctSpan.innerHTML = `<span style="color:#14b8a6; font-weight:600;">Uploaded!</span>`;
    showToast(`Successfully uploaded ${file.name}`);
    loadFiles();
    setTimeout(() => {
      progressItem.remove();
      if (progressList.children.length === 0) {
        progressCard.classList.add('hidden');
      }
    }, 2000);
  } catch (error) {
    pctSpan.innerHTML = `<span style="color:#f43f5e; font-weight:600;">Error</span>`;
    showToast(`Failed to upload ${file.name}${error.message ? `: ${error.message}` : ''}`);
  }
}
