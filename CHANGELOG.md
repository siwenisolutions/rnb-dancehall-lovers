# Changelog

All notable changes to this project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project aims to follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Mobile gallery: a scrollable row of event tags under the filters — tap a night to see only its photos.
- Event tags now show on desktop too, and also narrow the Vibes feed (not just the photo grid).
- Gallery search: matches pop up in a dropdown directly under the search bar.
- Explore view: a stories-style row of real member profiles (new public `GET /api/members`) above the images.
- Buyer accounts (`/account`) with saved payment details and frequent contact information.
- On-site ticket paywall on the event detail page (replacing the external ticket redirect).
- Contacts CRM: per-contact WhatsApp links and consented broadcasts (WhatsApp + email).
- Legal & Compliance register in the admin panel (renewal reminders and a Zimbabwe compliance checklist),
  persisted via `/api/admin/legal`.
- Admin photo albums with bulk actions, a keyboard lightbox, ZIP export (`/api/admin/export`) and a
  Google Drive "send to" integration point.
- Operations gate now offers "Create an account" as well as sign-in (still capped at three people,
  still behind the website admin login) via `POST /api/admin/ops/session/signup`.
- Operations → Activity & system logs: one newest-first feed merging website events (new
  `activity_log` table, written fire-and-forget by `audit.js`), app events and system errors, with
  the panel's time-range filter; pruned after 180 days.
- Repository documentation (`docs/`), CI workflow, issue/PR templates, CODEOWNERS, `.env.example`,
  `CHANGELOG.md` and `LICENSE`.

### Changed
- The App workspace moved into Operations Centre, behind the same three-person sign-in (`/api/admin/app` is now `/api/admin/ops/app`).
- Admin moved to the "Cavalry CRM" design; overview rebuilt as a balanced panel grid.
- Event list cards now show only the date and "Get Tickets"; the remaining actions live on the event page.
- Merchandise "Pay now" moved from the product grid to the product detail sheet.
- Photo gallery rebuilt as a masonry photo wall with a swipeable viewer.

### Fixed
- The welcome video no longer opens automatically on admin login.
- "Add event" / "Upload photos" buttons no longer overflow their container.
- Account sheets on phones: the close button stays reachable (sticky header, dynamic viewport height, safe-area padding).

## [1.0.0] - 2026-11

### Added
- Initial public site, admin panel and API on Cloudflare Workers + Neon Postgres.
- Events, photo gallery, merchandise shop and Paynow payments.
- Megaticket event sync and Google Drive photo import.
- Security baseline: CSP, headers, rate limits, Turnstile, security logging.

[Unreleased]: https://github.com/siwenisolutions/rnb-dancehall-lovers/compare/v1.0.0...cloudflare
