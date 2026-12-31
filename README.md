# TwoDrive

Temporary file sharing at [twodrive.mufidu.com](https://twodrive.mufidu.com). Files live in a Cloudflare R2 bucket and the app runs on a Cloudflare Worker, so it does not depend on the DeskMini.

## Architecture

- **UI:** static files in `public/` served by Workers Static Assets. The interface follows [DESIGN.md](DESIGN.md): a warm paper-ledger layout with a working light/dark theme, text-only controls, keyboard focus states, and no external fonts or decorative assets.
- **API:** `worker/index.mjs` on Cloudflare Workers.
- **Files:** R2 bucket `twodrive-files`, under `files/<slug>`.
- **Metadata and budgets:** D1 database `twodrive-db` (tables `files`, `uploads`, `budgets`).
- **Retention:** 7 days. Expired files are deleted lazily when the list or a download is requested.
- **Uploads:** files up to 8 MiB go in one streaming POST. Larger files (up to the 2 GiB app limit) use R2 multipart uploads in 8 MiB chunks, so the Worker never buffers a whole file.
- **Downloads:** streaming from R2 with single byte-range support.

The old Node/Express server and its dependencies were removed. The DeskMini `fileshare` WinSW service was stopped and unregistered; the R2 bucket and Worker do not need that machine.

## Free-tier guardrails

The Worker is on Workers Free. Static assets are free and unlimited; dynamic requests stop at Cloudflare's 100,000/day limit instead of billing. Workers Logs is disabled. D1 is on its free allowance.

R2 has a monthly free allowance of 10 GB-month storage, 1M Class A operations, and 10M Class B operations. The app enforces lower hard caps in `wrangler.toml` so it stays inside that allowance:

| Limit | App cap | R2 free allowance |
|---|---:|---:|
| Active plus pending storage | 8 GiB | 10 GB-month |
| Class A writes per UTC month | 50,000 | 1,000,000 |
| Class B reads per UTC month | 2,000,000 | 10,000,000 |

Every R2 read/write reserves budget in D1 first and gets a 429 or 503 once the cap is reached. Pending multipart uploads reserve quota at init, and the bucket lifecycle aborts incomplete multipart uploads after one day. R2 object deletes and multipart aborts are free operations.

The Cloudflare account still has the R2 pay-as-you-go subscription, and R2's free allowance is shared with other buckets on the account. The guard bounds TwoDrive itself; it cannot bound another bucket or a future Cloudflare pricing change.

## Development

Wrangler 4.177+ is installed globally. There are no npm dependencies to install.

```powershell
cd C:\Users\USER\repos\fileshare
npm test          # node --test tests/worker.test.mjs, uses node:sqlite as a D1 stand-in
wrangler dev      # local Worker with local R2/D1
wrangler deploy   # deploy Worker, assets, and twodrive.mufidu.com custom domain
wrangler tail twodrive
```

The Worker creates its D1 tables on first use. Bindings and public limits live in `wrangler.toml`.

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/files` | List active files |
| POST | `/api/upload` | Single-shot upload; raw request body, `X-File-Name` header (URI-encoded), `Content-Length` required |
| POST | `/api/upload/init` | Start multipart upload: JSON `{filename, size, contentType}` |
| PUT | `/api/upload/:uploadId/parts/:partNumber` | Upload one raw part (up to `CHUNK_SIZE`) |
| POST | `/api/upload/:uploadId/complete` | Finish multipart upload with `{parts:[{partNumber, etag}]}` |
| DELETE | `/api/upload/:uploadId` | Abort multipart upload |
| GET/HEAD | `/download/:slug` | Download or inspect file; supports `Range: bytes=start-end` |
| DELETE | `/api/files/:slug` | Delete file and metadata |
| POST | `/api/log-event` | Validate and log client-side copy events |
| GET | `/share/:slug` | Serve the SPA shell for a shared link |

## Operations

- Bucket: `twodrive-files` (Standard storage, no public access; only the Worker binding reaches it).
- Database: `twodrive-db` in APAC.
- Worker: `twodrive`, custom domain `twodrive.mufidu.com`, preview `twodrive.mufidu.workers.dev`.
- Pages: `/` serves the upload dashboard; `/share/overtime-december-2026` is the migrated existing link.
- Old local data under `shared_files/`, `metadata.json`, and `activity.log` is legacy from the DeskMini Node server and is gitignored.
