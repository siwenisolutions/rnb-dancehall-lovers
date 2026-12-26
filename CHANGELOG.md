# Changelog

All notable changes to this project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project aims to follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Mobile gallery: a scrollable row of event tags under the filters — tap a night to see only its photos.
- Buyer accounts (`/account`) with saved payment details and frequent contact information.
- On-site ticket paywall on the event detail page (replacing the external ticket redirect).
- Contacts CRM: per-contact WhatsApp links and consented broadcasts (WhatsApp + email).
- Legal & Compliance register in the admin panel (renewal reminders and a Zimbabwe compliance checklist),
  persisted via `/api/admin/legal`.
- Admin photo albums with bulk actions, a keyboard lightbox, ZIP export (`/api/admin/export`) and a
  Google Drive "send to" integration point.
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

## [1.0.0] - 2026-11

### Added
- Initial public site, admin panel and API on Cloudflare Workers + Neon Postgres.
- Events, photo gallery, merchandise shop and Paynow payments.
- Megaticket event sync and Google Drive photo import.
- Security baseline: CSP, headers, rate limits, Turnstile, security logging.

[Unreleased]: https://github.com/siwenisolutions/rnb-dancehall-lovers/compare/v1.0.0...cloudflare
