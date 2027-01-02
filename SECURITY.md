# Security notes: RnB Dancehall Lovers website

The website runs on a Cloudflare Worker with a Neon Postgres database. Unlike the app prototype, it has a real server, so every rule below is enforced on the server, not just in the visitor's browser. No system is immune to attack; this lists what is in place and what is still open.

## In place

| Area | What is in place |
| --- | --- |
| Content Security Policy | Sent with every page (`security.js`). Scripts run only from this site, Cloudflare Turnstile (`https://challenges.cloudflare.com`, also the only outside frame) and Cloudflare Web Analytics (`static.cloudflareinsights.com`, which reports to `cloudflareinsights.com`; Cloudflare adds it to every page): no inline scripts. Plugins (`object-src`), `base-uri` and `form-action` are locked; insecure requests are upgraded. Only this site may show the pages in a frame (the admin panel's Website text preview). Violations are reported to `/api/csp-report` and logged. |
| Security headers | `Strict-Transport-Security` (this host only, one year; not `includeSubDomains` while mail and cPanel still run on the old host), `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy` (camera, microphone, location etc. off), `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy`. Pages and API answers get them from `security.js`, files in `public/` from `public/_headers`, photos and videos from `worker.js` (plus a `sandbox` policy so a stored file can never run as a page). |
| Admin passwords | scrypt (N=16384, r=8, p=1, 16-byte random salt), constant-time comparison. Rules: at least 10 characters, not a common password, not containing the email. Temporary passwords must be changed at first login. Changing the password or "Log out everywhere" ends all other sessions. |
| Bot check (Turnstile) | Cloudflare Turnstile on the admin login, checkout, "Get event updates" signup and the ticket details step (`public/js/turnstile.js`). Most people see nothing; Cloudflare shows a "Verify you are human" box only when unsure. The server confirms each token with Cloudflare (`security.turnstile`): it must be for that form and this website, and works once. Checking is on when both `TURNSTILE_SITE_KEY` (in `wrangler.jsonc`) and the Worker secret `TURNSTILE_SECRET_KEY` are set. If Cloudflare can't be reached, orders and signups go through (logged) and the admin login is refused. |
| Brute force | Cloudflare rate limit of 10 login attempts a minute per address, plus 10 failures per 15 minutes per address. An account locks after 5 wrong passwords, for 15, then 30, then 60 minutes as failures continue. A hidden "website" box on the login form catches bots. |
| Account enumeration | Login always answers "Wrong email or password" and does the same password work for unknown emails. (A locked account still says it is paused, which shows that the email has a login; accepted, as only Siweni and the client have logins.) |
| Sessions | Signed (HMAC-SHA256) cookie, `__Host-` prefix, `HttpOnly; Secure; SameSite=Strict`, 12 hours (or 30 days with "keep me logged in"). Expired temporary logins are refused. |
| Cross-site requests (CSRF) | Admin changes need the `X-RNB-Admin` header (impossible cross-site without a CORS preflight, which is never allowed) and are refused when the browser says the request came from another site. Orders, signups and page counts from other sites are refused too. Paynow's server messages are unaffected. |
| XSS | Website text is HTML-escaped on the server; page scripts build the page with `textContent`, never `innerHTML` with typed text. Links must be http(s). JSON in pages escapes `<`. |
| Spoofing | Control characters, right-to-left overrides and invisible characters are removed from all typed text (names, captions, website text, orders, signups). |
| Rate limits | Cloudflare's rate limiter (`wrangler.jsonc`): login 10/min, orders 5/min (and 15/hour), order status checks 60/min, signup forms 30/min, page counting and CSP reports 120/min, per visitor address. |
| Uploads (admin only) | Type is read from the file's own bytes (JPEG, PNG, WebP, GIF, HEIC, AVIF; MP4, MOV, WebM for the header video), never the file name. SVG, HTML and anything else is refused. Size limits (15 MB photos, 40 MB videos) and a storage cap. Photos lose hidden details (EXIF, such as the GPS location) whether they are shrunk or kept as uploaded; the orientation is kept. Files live in object storage under numeric names, served with their checked type and `nosniff`. |
| Shop payments (Paynow) | Prices, stock and sizes come from the database, never the browser. Paynow's SHA-512 hash is checked (constant time) on every Paynow answer; the poll address must be Paynow's. An order is marked paid only by a hash-checked Paynow message for at least the order total; a browser return never marks it paid. A paid order never goes back to pending or cancelled, and repeated messages change nothing. Paynow's status updates are saved before the answer goes back (on Workers, work after the answer can be stopped). |
| Payment key | The Paynow integration key saved in the admin panel is stored encrypted (AES-256-GCM, key derived from `SESSION_SECRET`) and never sent back to the browser. It can instead be a Worker secret (`PAYNOW_INTEGRATION_KEY`). No keys are in the repository. |
| Customer data | The public order page shows only part of the paying phone number. Order numbers have 8 random hex characters and status checks are rate limited. |
| Security logs | One JSON line per event in Cloudflare Workers Logs (Worker → Observability), filter on `security`: logins (ok, failed, locked, rate limited, bot trap), every admin change (who, what, when, from where), orders and payment status changes, bad Paynow hashes, short payments, CSP violations and scanner probes. Passwords, keys and cookies are never logged. |
| Scanners | Cloudflare blocks requests for `.env`, `.git`, `.aws`, `.ssh`, WordPress, `xmlrpc`, phpMyAdmin, `cgi-bin` and PHP/ASP/JSP/backup/SQL files before they reach the Worker (custom rule 2). Any that get through get a plain 404 and a log line. |
| Cloudflare edge (dashboard, zone `rnbdancehalllovers.co.zw`) | Custom rules, in order: 1. `/api/paynow/result` skips the other custom rules, rate limiting, managed rules, Browser Integrity Check and Security Level, so Paynow's server messages always arrive; 2. scanner paths blocked; 3. managed challenge on the admin page (`/admin`, `/admin/`, `/admin.html`; not the admin API, so a long-open admin page keeps working). Rate limiting rule: more than 5 POSTs in 10 seconds from one address to `/api/admin/login`, `/api/orders` or `/api/contacts` is blocked for 10 seconds. AI training crawlers are blocked (search engines and people's AI assistants are allowed). Always Use HTTPS, TLS 1.2 minimum, TLS 1.3. Bot Fight Mode stays **off**: on the free plan it can't be skipped for Paynow's callbacks. DNSSEC is **not possible**: the `.zw` zone isn't DNSSEC-signed, so there is nowhere to publish the key. |
| Self-XSS | A console warning on every page tells people not to paste code from strangers. |
| Supply chain | No outside scripts except Cloudflare's own: Turnstile (loaded only when a form opens) and the Web Analytics beacon. Dependencies: `npm audit` clean (December 2026). |
| Reporting | `/.well-known/security.txt` points to the site's contact email. |

## Still open (do before ticket sales or larger payments)

1. **Turnstile secret:** add the Worker secret `TURNSTILE_SECRET_KEY` (Turnstile → "RnB Dancehall Lovers website forms" → Secret key) to switch on server checking. Until then the check runs in the page but isn't enforced.
2. **Cloudflare Access** (Zero Trust free plan, up to 50 users) in front of `/admin` and `/api/admin`, with one-time codes to the admins' emails. Setting up Zero Trust asks for payment details even on the free plan.
3. **Email:** SPF, DKIM and DMARC once mail moves to Google Workspace; then HSTS can add `includeSubDomains`.
4. **Admin logins:** remove logins that are no longer used (one was created on first start and has never been used).
5. **Ticketing:** when tickets are sold here, sign tickets on the server (never with a key that ships to the browser), check each one against the database at the door and let it in once.
6. **Paynow:** test successful, failed, cancelled and repeated payments with Paynow's test credentials before going live; keep test and live keys apart.
7. **GitHub:** make the repository private, turn on secret scanning, and protect the `cloudflare` branch.
8. **Backups:** confirm Neon's restore window, and test a restore to a branch.

## Reporting a problem

Email the address in `/.well-known/security.txt`. Please don't test against the live payment flow.

## Notes added 2026-12-18
- `GET /api/app` is public on purpose (CORS `*`): events, gallery and shop data that is already on the website. It never returns contacts, orders or admin data.
- `GET /api/buyer` only tells the browser whether it has the `rnb_buyer` cookie (HttpOnly, 400 days). The cookie holds no personal data. It is set after a ticket details form is saved.
- The ticket window frames only the https ticket providers (`frame-src https:`) via `/api/ticket-frame`.

## Notes added 2027-01-02 (full security pass)
- **Wrong passwords** (shoppers, admins, Operations) are counted in one database step (`auth.countWrong`), so many tries sent at the same moment are all counted. Every fifth wrong try pauses the account for 15, 30, then 60 minutes. Text-message codes are counted before they are compared.
- **Google and Apple sign-in** only finishes in the browser that started it (cookie `rnb_oauth`), and only an email the provider has verified opens an account.
- **Private pictures in the app:** media of private or hidden posts and of expired stories opens only with its key (`?k=`, made by `shared.mediaKey`). Any new answer that lists post media must send `k`, and the apps must add it to the address.
- **Operations:** changing a password needs the current one. Two-step sign-in cannot be switched off by starting its setup again, and its secret is stored encrypted.
- **Shop:** paying never changes the email an account signs in with. Money that arrives for a cancelled order, or a paid ticket order without tickets, is reported to Operations.
- **Attack tests:** `node tools/dev/attack-test.mjs` runs 26 attacks against a local copy. Never run it against the live site.
- `wrangler` (used only to publish) still has open npm warnings with no fixed version. Nothing that runs live is affected.
