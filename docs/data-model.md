# Data model

**Neon Postgres** through the serverless HTTP driver (`db.js`). There are no pooled connections and no
request-scoped transactions on Workers, so the schema favours single-statement operations and idempotent
writes.

The schema is defined in `db.js` and applied by the scheduled job. Bump `SCHEMA_VERSION` whenever the
schema changes. Current: **`cf-6`**.

## Tables

| Table | Holds | Notes |
| --- | --- | --- |
| `settings` | Key/value configuration | Includes `_schema_version`, editable website text (`c:<key>`) and the `legal_documents` register |
| `admins` | Admin accounts | `scrypt` password hashes; login source of truth |
| `events` | Events | Upcoming/past, venue, times, ticket link, cover |
| `media` | Photos and videos | Metadata only — the bytes live in object storage |
| `products` | Merchandise | Variants, prices, stock |
| `orders` | Shop orders | Status lifecycle, payment reference, customer snapshot |
| `buyers` | Buyer accounts | Customer logins and saved details |
| `contacts` | CRM contacts | Signup/ticket/order sources, consent flag |
| `visit_views` | Page-view counts | Anonymous, no cookies |
| `visit_visitors` | Visitor codes | Rotated; old codes cleared by the job |
| `visit_sources` | Traffic sources | Where visits came from |
| `megaticket_seen` | Megaticket sync state | Prevents re-importing/duplicating |
| `drive_imports` | Google Drive import jobs | Progress and linked folders |
| `drive_removed` | Deleted Drive media | Stops deleted photos being re-imported |

> This list mirrors `db.js`; treat the file as the source of truth and update this document when it changes.

## Single source of truth

The guiding rule (from the project brief): **a ticket bought on the website must be immediately visible in
the app and the CRM, and an administrator should manage the underlying record once.** In practice this
means:

- One `events` row per event is shared by the website, the API and the admin panel.
- One `products`/`orders` model backs the shop wherever it is browsed.
- One `contacts` record backs the CRM — a signup, a ticket buyer and a shop order all resolve to the same
  person where possible, with `source` recording how they arrived.

## Conventions

- Timestamps are stored in **UTC**; Zimbabwe local time (`Africa/Harare`, UTC+2) is applied for display and
  for admin datetime fields.
- Text typed by users is sanitised on the way in (control characters removed) and HTML-escaped on the way
  out; pages are built with `textContent`, never `innerHTML` with typed data.
- Sensitive values (the Paynow integration key) are stored **encrypted**, never in clear text.
- Files are stored under numeric names and served with a checked type and `nosniff`.

## Related

- [architecture.md](architecture.md) — how the modules use these tables.
- [runbooks/backup-and-restore.md](runbooks/backup-and-restore.md) — protecting this data.
