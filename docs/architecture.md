# Architecture

This document explains how the platform is put together and why. For the security posture see
[../SECURITY.md](../SECURITY.md); for tables see [data-model.md](data-model.md).

## Shape of the system

Everything runs as **one Cloudflare Worker** (`worker.js`), backed by **Neon Postgres** and an
**S3-compatible object store** for media. There is no separate backend server to operate.

```
Browser / Mobile app
        │  HTTPS
        ▼
Cloudflare edge  ── static assets (public/), cache, WAF, rate limits, Turnstile
        │
        ▼
Worker (worker.js)
        ├── /media/:id  ──────────────► object storage (photos, video) + edge cache
        ├── /api/*      ──────────────► Express app
        ├── HTML pages  ──────────────► Express app (text injected, then cached)
        └── scheduled   ──────────────► jobs.js
                     │
                     ▼
              server.js + domain modules ──► Neon Postgres (db.js)
```

## Request flow

1. **Static assets** (CSS, JS, images, the welcome video) are served straight from Cloudflare's edge
   (`public/`, declared under `assets` in `wrangler.jsonc`) — free and effectively unlimited.
2. **HTML pages** are *not* served as static files. `public/.assetsignore` keeps them out of the asset
   bundle; `tools/cf-build.js` bakes them into `generated/pages.js` at deploy time so the Worker can fill
   in editable text (`content.js`, `{{key}}` placeholders) before returning a page.
3. **API routes** are handled by the Express app in `server.js`, which is organised into small domain
   modules (see the [module map](#module-map)).
4. **Media** (`/media/:id`) is streamed from object storage by `worker.js` and kept in Cloudflare's cache.

## Module map

| Module | Responsibility |
| --- | --- |
| `worker.js` | Worker entry: routing, media serving, scheduled trigger, edge behaviour |
| `server.js` | Express app: page rendering, public API, admin API |
| `db.js` | Neon Postgres access, schema and defaults (`SCHEMA_VERSION`) |
| `auth.js` | Admin authentication, sessions, password rules and lockouts |
| `buyers.js` | Buyer (customer) accounts and saved details |
| `contacts.js` | CRM contacts, consent, CSV export |
| `content.js` | Editable website text definitions and storage |
| `shop.js` | Products, orders and the Paynow integration |
| `megaticket.js` | Megaticket event sync |
| `drive.js` | Google Drive folder import |
| `jobs.js` | Scheduled job runner (Drive steps, tidy-up coordination) |
| `storage.js` | Object-storage access (upload, fetch, delete) |
| `images.js` | Image validation and processing |
| `duplicates.js` | Duplicate detection |
| `security.js` | CSP, security headers, rate limits, Turnstile, security logging |
| `seo.js` | robots.txt, sitemap, structured data |
| `social.js` | Social post import |
| `visits.js` | Anonymous visitor counting and source tracking |

## Free-plan constraints (and how they shape the code)

The project deliberately runs within Cloudflare's free plan. That drives several decisions:

- **~10 ms CPU per request** → images are shrunk in the **admin's browser** before upload (WebP, or JPEG
  where WebP is unavailable) rather than on the server.
- **No pooled DB connections on Workers** → the Neon HTTP driver runs **one query per request**; there are
  no long transactions on request paths.
- **50 outbound requests per invocation** → server-side fetches (Megaticket flyers, social media) are
  processed in small, bounded batches.
- **128 MB memory** → the media ZIP export streams one object at a time rather than loading everything up.
- **100,000 requests/day** → aggressive edge caching for pages and media, and a single scheduler entry.

## Scheduled jobs

`wrangler.jsonc` registers one cron (`*/5 * * * *`) handled in `worker.js`:

- **Every run:** one step of a waiting Google Drive import — but only when the `drive-work` flag in the
  `FLAGS` KV namespace says there is work, so the database can sleep when idle.
- **Every 3 hours:** Megaticket sync — add new events, follow date/venue changes.
- **Every 6 hours:** apply the schema (bump `SCHEMA_VERSION` when it changes), check Drive folders for new
  photos, tidy storage, clear old visitor codes and unpaid orders.

## Failure & recovery

- The system is designed to degrade gracefully: if Google Drive or a social source is unreachable, imports
  simply retry on the next run.
- Payment state is only advanced by a verified Paynow callback — a browser return never marks an order
  paid (see [runbooks/payments.md](runbooks/payments.md)).
- Database restore and media backup procedures are in
  [runbooks/backup-and-restore.md](runbooks/backup-and-restore.md).
