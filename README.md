# Premium Ephemeral File Sharing Server

A beautiful, light, space-themed file-sharing web application built for seamless temporary file sharing. Features a sleek glassmorphic UI, mobile-friendly touch targets, automated lifecycle purging, and dictionary-based memorable links.

**Production URL:** [https://twodrive.mufidu.com](https://twodrive.mufidu.com)

---

## 🚀 Features

- **Large File Support:** Allows uploading files up to **2 GB**.
- **Memorable Links:** Automatically generates memorable URLs using a 2-word random combination of Datacom/IP/MPLS technical terms (e.g., `https://twodrive.mufidu.com/share/ospf-bgp`).
- **Auto-Expiration:** Shared files automatically expire and are purged after **7 days** (running on passive checks and an hourly background task).
- **Responsive UI/UX:**
  - Modern space-inspired background with high-performance CSS glassmorphism panels.
  - Interactive drag-and-drop region with live upload progress tracking.
  - Mobile optimized layout: switches to high-tap-target emoji-only buttons (`🔗`, `📥`, `🗑️`) on smaller screens to avoid wrapping and text truncation.
- **Robust Event Logging:**
  - Console prints pretty, color-coded, emoji-labeled activities (`🚀`, `📤`, `📥`, `🗑️`, `🧹`, `❌`, `🔗`).
  - Client copy link actions are tracked and sent to the backend.
  - All logs are stripped of ANSI colors and persisted to `activity.log`.
- **Atomic Operations:** Uses temporary-swap naming conventions on disk to guarantee zero metadata file corruption during concurrent operations.

---

## 🛠️ Architecture & Tech Stack

- **Frontend:** Vanilla HTML5, modern typography (Outfit, JetBrains Mono), and flexible CSS3. No heavy JS frameworks.
- **Backend:** Node.js Express server.
- **Multipart Upload Engine:** Multer.
- **Database:** Flat JSON database (`metadata.json`) designed with atomic write swap files.
- **Test Suite:** Native Node.js test runner (`node --test`) with decoupled mock databases for integration testing.

---

## 📦 Getting Started

### 1. Installation

Clone the repository and install the dependencies:
```bash
npm install
```

### 2. Running Tests

Run the integration and unit tests:
```bash
npm test
```

### 3. Running Server Locally

Start the server locally on port 3000:
```bash
npm start
```

---

## 🌐 Production Ingress Tunnel Routing

This application is designed to be hosted from local servers (e.g., Android/Termux) and exposed securely using a Cloudflare Tunnel:

1. Map the ingress domain in your `config.yml`:
   ```yaml
   ingress:
     - hostname: twodrive.mufidu.com
       service: http://localhost:3000
   ```
2. Create the DNS CNAME record:
   ```bash
   cloudflared tunnel route dns <tunnel-uuid> twodrive.mufidu.com
   ```
3. Boot the tunnel using the CGO network resolver bypass to resolve Android DNS loopback issues:
   ```bash
   GODEBUG=netdns=cgo cloudflared tunnel run
   ```

---

## 📄 License

Open-source and free to use. Made with ❤️.
