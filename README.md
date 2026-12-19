# RnB Dancehall Lovers — Website, Admin CRM & API

[![CI](https://github.com/siwenisolutions/rnb-dancehall-lovers/actions/workflows/ci.yml/badge.svg)](https://github.com/siwenisolutions/rnb-dancehall-lovers/actions/workflows/ci.yml)
[![License: Proprietary](https://img.shields.io/badge/license-proprietary-red.svg)](LICENSE)

The full web platform for **RnB Dancehall Lovers**, an R&B / dancehall events brand in Harare, Zimbabwe:
the public marketing site, events and merchandise commerce, the client admin panel (CRM) and the API
that powers them.

**Live:** https://rnbdancehalllovers.co.zw

---

## Contents

- [Overview](#overview)
- [Features](#features)
- [Tech stack](#tech-stack)
- [Architecture](#architecture)
- [Repository layout](#repository-layout)
- [Getting started](#getting-started)
- [Configuration](#configuration)
- [Testing](#testing)
- [Deployment](#deployment)
- [Security](#security)
- [Documentation](#documentation)
- [License](#license)

---

## Overview

One Cloudflare Worker serves the whole product:

- the **public website** (`/`, `/events`, `/events/:id`, `/gallery`, `/shop`, `/account`);
- a **JSON API** consumed by the website and the companion mobile app;
- the **client admin panel** at `/admin` — a CRM for events, photos, merchandise, contacts, orders,
  site text and legal/compliance records.

Data lives in **Neon Postgres**; photos and videos live in **S3-compatible object storage**. HTML pages
are built at deploy time so the Worker can inject editable site text.

The project targets Cloudflare's **free plan**, which is why several design choices (browser-side image
shrinking, per-request CPU budgets, a single scheduled job) exist — see [docs/architecture.md](docs/architecture.md).

## Features

**Public website**

- Editorial home page, event listing (upcoming / past), event detail pages.
- Photo gallery presented as a masonry "photo wall", grouped by day, with a full-screen viewer.
- Merchandise store (product grid + detail sheet) and a drop-shipping style order flow.
- Buyer accounts (`/account`) that save payment details and frequent contact information.
- Editable copy — every fixed string is managed from the admin panel.

**Commerce**

- Events ticketing with an on-site ticket paywall (details → quantity → pay) and a shareable order page.
- Merchandise with variants, stock and Paynow (EcoCash / OneMoney / InnBucks / card) payments.
- Server-side price, stock and hash verification — orders are only marked paid by a verified Paynow callback.

**Admin CRM**

- Overview dashboard reconciling real ticket + shop revenue, orders, contacts and storage.
- Events workspace, photo albums, Google Drive import, order management.
- Contacts (CRM) with consent tracking, CSV export, WhatsApp links and consented broadcasts.
- Editable website text, storage monitor and a **Legal & Compliance** document register
  (renewal reminders, Zimbabwe compliance checklist).

**Platform**

- Email + password admin auth with scrypt hashes, lockouts and signed `__Host-` session cookies.
- Cloudflare Turnstile bot checks, rate limiting, a strict Content Security Policy and security logging.
- Scheduled jobs: Megaticket event sync, Drive imports, schema migration, storage tidy-up.

## Tech stack

| Layer | Choice |
| --- | --- |
| Runtime | Cloudflare Workers (`nodejs_compat`), scheduled triggers |
| Server | Node/Express (`server.js`) adapted to the Workers runtime |
| Database | Neon serverless Postgres (HTTP driver, no pooled connections) |
| Object storage | S3-compatible media storage (photos + video) |
| Front end | Hand-written HTML/CSS/vanilla JS (no framework, no build step) |
| Auth | `scrypt` password hashes, signed HMAC-SHA256 session cookies |
| Payments | Paynow (Zimbabwe) |
| Bots / security | Cloudflare Turnstile, WAF, rate limiting, CSP |
| Tests | `node --test` (`test/*.test.js`) |
| Tooling | Wrangler, `tools/cf-build.js` (page bundling) |

## Architecture

```
Browser / Mobile app
        │  HTTPS
        ▼
Cloudflare edge  ── static assets (public/), cache, WAF, rate limits
        │
        ▼
Worker (worker.js) ──►  /media/:id  ──► object storage (S3-compatible)
        │
        ├──► Express app (server.js + domain modules)
        │            │
        │            ▼
        │        Neon Postgres (db.js)
        │
        └──► Scheduled job (jobs.js): Megaticket sync, Drive import, schema, tidy-up
```

Full detail — request flow, the module map, the free-plan constraints and the background-job model — is
in [docs/architecture.md](docs/architecture.md).

## Repository layout

| Path | Purpose |
| --- | --- |
| `worker.js` | Cloudflare Worker entry: routes, media serving, scheduled trigger |
| `server.js` | Express app: pages, public API and admin API |
| `db.js` | Neon Postgres access, schema and defaults |
| `auth.js` | Admin authentication, sessions and password rules |
| `buyers.js` | Buyer (customer) accounts |
| `contacts.js` | CRM contacts, consent and export |
| `content.js` | Editable website text (page copy) |
| `shop.js` | Merchandise products, orders and Paynow integration |
| `megaticket.js` | Megaticket event sync |
| `drive.js` / `jobs.js` | Google Drive import and the scheduled job runner |
| `storage.js` | Object-storage (media) access |
| `images.js` / `duplicates.js` | Image handling and de-duplication |
| `security.js` | CSP, headers, rate limits, Turnstile, security logging |
| `seo.js` / `social.js` / `visits.js` | SEO endpoints, social import, anonymous visitor counting |
| `merch-seed.js` | Seed data for merchandise |
| `public/` | The website: pages, CSS, JS, images, `_headers` |
| `tools/` | Build (`cf-build.js`), local dev services, welcome-video pipeline |
| `test/` | Node test-runner suites |
| `wrangler.jsonc` | Worker configuration (routes, bindings, rate limits) |
| `.github/` | CI workflow, issue/PR templates, CODEOWNERS |
| `docs/` | Architecture, data model, deployment and runbooks |

## Getting started

Requires **Node.js ≥ 20**.

```bash
git clone https://github.com/siwenisolutions/rnb-dancehall-lovers.git
cd rnb-dancehall-lovers
npm install
```

Run locally with stand-ins for Neon, object storage and Google Drive:

```bash
# 1. Start the local stand-in services (Postgres-over-HTTP, S3, Drive)
node tools/dev/local-services.js

# 2. Copy the example env and fill it in (see .dev.vars.example)
cp .dev.vars.example .dev.vars

# 3. Start the Worker with the scheduled trigger available
npx wrangler dev --test-scheduled
```

The admin panel is at `/admin`. On a brand-new database the first admin login is created from the site's
contact email (or `ADMIN_EMAIL`) with `ADMIN_PASSWORD` as a temporary password that must be changed.

## Configuration

All configuration is environment variables / Worker secrets. Start from the examples:

- [.env.example](.env.example) — variables and their purpose.
- [.dev.vars.example](.dev.vars.example) — a ready-to-edit set for local development.

The full list, including how to set them in the Cloudflare dashboard, is in
[docs/deployment.md](docs/deployment.md#configuration). **Never commit real secrets** — `.dev.vars*` and
`.env*` are git-ignored (except the `.example` files).

## Testing

```bash
npm test          # node --test test/*.test.js
```

CI runs the same suite on every push and pull request (see [.github/workflows/ci.yml](.github/workflows/ci.yml)).

## Deployment

Cloudflare **Workers Builds** is connected to this repository and deploys the production branch
(`cloudflare`) on every push. The deploy runs `node tools/cf-build.js` (to bundle pages) and then
`npx wrangler deploy`.

Step-by-step instructions, the custom-domain setup and the settings list are in
[docs/deployment.md](docs/deployment.md).

## Security

The security model — headers and CSP, rate limits, login protection, upload validation, Paynow
verification, security logs, and the items still open before ticket sales go live — is documented in
[SECURITY.md](SECURITY.md) and [docs/runbooks/payments.md](docs/runbooks/payments.md).

Please report vulnerabilities privately (see `/.well-known/security.txt`), not in public issues.

## Documentation

| Document | Contents |
| --- | --- |
| [docs/architecture.md](docs/architecture.md) | Request flow, module map, free-plan constraints, jobs |
| [docs/data-model.md](docs/data-model.md) | Tables, relationships and the single-source-of-truth rules |
| [docs/deployment.md](docs/deployment.md) | Environments, configuration, deploy and roll-back |
| [docs/runbooks/authentication.md](docs/runbooks/authentication.md) | Admin/buyer auth, password resets, lockouts |
| [docs/runbooks/payments.md](docs/runbooks/payments.md) | Paynow setup, verification, test plan |
| [docs/runbooks/backup-and-restore.md](docs/runbooks/backup-and-restore.md) | Database + media backup and restore |
| [SECURITY.md](SECURITY.md) | Security posture and open items |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Branching, commits, reviews |
| [CHANGELOG.md](CHANGELOG.md) | Notable changes |

## License

Proprietary — © 2026 Siweni Solutions. All rights reserved. See [LICENSE](LICENSE).
