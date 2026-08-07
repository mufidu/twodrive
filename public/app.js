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

    filesBody.innerHTML = files.map(file => {
      const link = `${window.location.origin}/share/${file.slug}`;
      return `
        <tr>
          <td class="mono-text file-name" title="${file.name}">${file.name}</td>
          <td class="meta-text">${formatBytes(file.size)}</td>
          <td class="expiry-text">${file.expiresInDays} days</td>
          <td>
            <div class="actions-container">
              <button class="btn btn-secondary btn-icon" onclick="copyLink('${link}', '${file.name}')">
                <span class="btn-emoji">🔗</span><span class="btn-text">Copy Link</span>
              </button>
              <a class="btn btn-primary btn-icon" href="/download/${file.slug}">
                <span class="btn-emoji">📥</span><span class="btn-text">Download</span>
              </a>
              <button class="btn btn-danger btn-icon" onclick="deleteFile('${file.slug}')">
                <span class="btn-emoji">🗑️</span><span class="btn-text">Delete</span>
              </button>
            </div>
          </td>
        </tr>
      `;
    }).join('');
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

function handleFiles(files) {
  [...files].forEach(uploadFile);
}

function uploadFile(file) {
  progressCard.classList.remove('hidden');

  const progressItem = document.createElement('div');
  progressItem.className = 'progress-item';
  progressItem.innerHTML = `
    <div class="progress-info">
      <span class="mono-text">${file.name}</span>
      <span class="pct">0%</span>
    </div>
    <div class="progress-bar-bg">
      <div class="progress-bar-fill"></div>
    </div>
  `;
  progressList.appendChild(progressItem);

  const bar = progressItem.querySelector('.progress-bar-fill');
  const pctSpan = progressItem.querySelector('.pct');

  const xhr = new XMLHttpRequest();
  const formData = new FormData();
  formData.append('file', file);

  xhr.upload.addEventListener('progress', (e) => {
    if (e.lengthComputable) {
      const percent = Math.round((e.loaded * 100) / e.total);
      bar.style.width = `${percent}%`;
      pctSpan.textContent = `${percent}%`;
    }
  });

  xhr.addEventListener('load', () => {
    if (xhr.status === 200) {
      const res = JSON.parse(xhr.responseText);
      pctSpan.innerHTML = `<span style="color:#14b8a6; font-weight:600;">Uploaded!</span>`;
      showToast(`Successfully uploaded ${file.name}`);
      loadFiles();
      setTimeout(() => {
        progressItem.remove();
        if (progressList.children.length === 0) {
          progressCard.classList.add('hidden');
        }
      }, 2000);
    } else {
      pctSpan.innerHTML = `<span style="color:#f43f5e; font-weight:600;">Error</span>`;
      showToast(`Failed to upload ${file.name}`);
    }
  });

  xhr.addEventListener('error', () => {
    pctSpan.innerHTML = `<span style="color:#f43f5e; font-weight:600;">Failed</span>`;
    showToast(`Network error uploading ${file.name}`);
  });

  xhr.open('POST', '/api/upload');
  xhr.send(formData);
}
