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
- Mobile Explore: "Suggested profiles" and "Gallery" subtitles over the member row and photo grid.
- Events can list physical/door ticket options (Admin → event form): a "Buy in person" button opens a picker that sends a ready-made WhatsApp message.
- "Get Tickets" opens an on-site package picker (own ticket types, or the event's ticket packages) instead of the external ticket site. Each card has Checkout (paused), Pay in cash, Book a Table and Copy link.
- Ticket package cards rebuilt to the tier-card design: event photo bleeding off the top with a gradient fade, "Most popular" badge, perk list, and all four actions on one line in the mockup's colours. The sold-out state was removed — Checkout is the only paused button.
- Admin → Tickets: codes held for a cash reservation now show "Approve — release tickets" and "Decline" right on the ticket, wired to the order so the buyer's QR unlocks (or the code returns to the pool) automatically.
- Operations activity log: page hits on event pages show the event title instead of the raw `/events/6`-style path.
- Door check: the "Scan a ticket QR code" idle panel now stacks icon, heading, hint and Start camera button on separate centred lines (the heading and hint used to run together).
- Cash ticket orders now reserve their codes until the admin marks the order paid; the QR ticket unlocks only after confirmation, with a Download button on each pass.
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
- Events page: removed the "Event calendar" heading.
- Home intro cards on phones: "RnB Dancehall Lovers" and "Born in Zimbabwe" sit side by side in a
  swipeable row under the hero.
- Shop product page: top spacing now also clears the event countdown bar, so the site header no
  longer covers the product header or close button.
- Member profile pages at `/u/:id`: tapping a member in the Explore row opens an Instagram-style
  profile — the account page's app-style layout on phones, the gallery's rail + feed layout on
  computers — with real follower/following counts, a "People to follow" banner with suggested
  members, and an empty "No posts yet" state until members can post.
- Following: `buyer_follows` table and `POST /api/members/:id/follow` (signed-in buyers only);
  follow/unfollow is audit-logged.
- Operations → Member accounts: search any website or app account by name, email, phone or handle
  and remove it (`GET`/`DELETE /api/admin/ops/accounts`), for cleaning up test accounts.
- Public/private profiles: a "Public profile" toggle in Edit profile (`buyers.is_public`). Private
  accounts leave the Explore member row, their `/u/:id` page answers "not found" to everyone but
  the owner, and they cannot be followed. On by default.
- Shop on phones: product cards now use the same dark photo-card design as the desktop version
  (gradient overlay, price pill, Buy button) instead of the separate white card layout.
- Vibes gradients (story rings, featured banner, Create a post) moved from purple-pink to
  blue-purple so they read as the brand's own, not Instagram's.
- Vibes rail menu: the active item (Vibes / Explore / Reels) now gets the same pink pill as the
  site header's active link instead of only a coloured icon.
- Home merch: the product cards moved into the left column as a sideways-scrolling strip above
  the "Shop merch" button — roughly half the section width on computers (overflow cards scroll
  into view) and above the colourful item pills on phones.
- Vibes gradients (story rings, featured banner, Create a post) now use the brand's orange and
  white instead of the Instagram-style purple-pink/blue.
- Vibes featured banner headline uses the big Anton display style of the "Upcoming events"
  section titles.
- Countdown bar on phones: the event name and the countdown now crossfade when they swap
  instead of cutting instantly.
- Home hero video: muted attribute is always set and playback retries on the first tap and on
  tab focus, so phones that refuse autoplay (Low Power Mode, data saver) start it as soon as
  they can.
- Vibes event tags now list every event with photos right away — `/api/photos` returns per-event
  totals instead of only tagging events whose pictures have been scrolled into view.
- Vibes active filter chips (All photos etc.) and desktop event tags are pink instead of black;
  story rings use the pink + Get-tickets-yellow gradient.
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
