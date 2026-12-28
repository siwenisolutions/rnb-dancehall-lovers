# Deployment

The site runs as a Cloudflare Worker deployed by **Workers Builds** from this repository. The production
branch is **`cloudflare`**.

## Environments

| Environment | Where | Data |
| --- | --- | --- |
| Local | `wrangler dev` + `tools/dev/local-services.js` stand-ins | local Postgres, local S3, local Drive |
| Production | Cloudflare Worker `rnb-dancehall-lovers` | Neon Postgres (main branch), Neon object storage |

There is currently no separate staging environment. **Test payment changes against Paynow's test
credentials before touching production** (see [runbooks/payments.md](runbooks/payments.md)).

## Configuration

Plain values live in `wrangler.jsonc`; secrets are set in the Cloudflare dashboard
(**Worker → Settings → Variables and Secrets**). Never commit real values — see [.env.example](../.env.example).

| Name | Type | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Secret | Postgres connection string (Neon project, main branch) |
| `SESSION_SECRET` | Secret | Signs login cookies **and** derives the key that encrypts the Paynow integration key. It also protects two-step login and the nightly backups. Changing it logs everyone out, needs the payment keys typed in again, turns every authenticator app off, and older backups open only with the old value. Keep a copy somewhere safe |
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` | Secret | Object-storage credential (`storage:read`, `storage:write`) |
| `AWS_REGION` / `AWS_ENDPOINT_URL_S3` / `MEDIA_BUCKET` | Var | Object-storage endpoint and bucket (in `wrangler.jsonc`) |
| `CANONICAL_HOST` | Var | Canonical domain; other hosts redirect here |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Secret | Only for a brand-new database: first login email and temporary password |
| `ADMIN_RESET_PASSWORD` / `ADMIN_RESET_EMAIL` | Secret | Optional one-time password reset; remove after use |
| `TURNSTILE_SITE_KEY` | Var | Turnstile site key (public; in `wrangler.jsonc`) |
| `SENTRY_DSN` | Var | Where errors are sent in Sentry (send-only; in `wrangler.jsonc`). Remove it to stop sending |
| `RESEND_API_KEY` | Secret | Resend (account infornbdls@gmail.com). Switches on every email (`mail.js`): tickets, password links, login codes, event news (`news.js`) |
| `RESEND_WEBHOOK_SECRET` | Secret | From Resend → Webhooks → `/api/resend/webhook` (delivered, bounced, complained). Shows what arrived and stops writing to dead addresses |
| `NEWS_A_DAY` | Var | Most news emails a day (default `60`: Resend's free plan allows 100 in all) |
| `FIREBASE_SERVICE_ACCOUNT` | Secret | The whole service account file from Firebase (project `rnb-dancehall-lovers`). Switches on phone notifications (`push.js`) |
| `POSTHOG_KEY` | Var (in `wrangler.jsonc`) | PostHog project key, EU region (`analytics.js`). Counts sign-ups and orders, nothing personal. Off without it |
| `TURNSTILE_SECRET_KEY` | Secret | Turnstile secret — switches on server-side bot checking |
| `PAYNOW_INTEGRATION_ID` / `PAYNOW_INTEGRATION_KEY` / `PAYNOW_AUTH_EMAIL` | Secret | Paynow credentials (or set in the admin panel) |
| `GOOGLE_API_KEY` | Secret | Optional Drive API key for very large folders |
| `MEDIA_LIMIT_MB` | Var | Storage cap shown in the admin panel (default `5120`) |

The `FLAGS` KV namespace is bound in `wrangler.jsonc` and auto-provisioned on first deploy.

## Deploy

Deploys are automatic:

1. Push (or merge a PR) to **`cloudflare`**.
2. Cloudflare Workers Builds runs the build command from `wrangler.jsonc`:
   `node tools/cf-build.js` — this bundles the HTML pages into `generated/pages.js`.
3. It then runs `npx wrangler deploy`.

To deploy manually (requires Wrangler auth):

```bash
npx wrangler deploy        # runs the build first
```

### Test copy (staging)

`npx wrangler deploy --env staging` (or a second Workers Build with that deploy command) publishes a separate
Worker, `rnb-staging`, at its own `workers.dev` address. It never shares anything with the live site:

1. In Neon, make a branch called `staging` and an Object Storage credential for it.
2. Set `AWS_ENDPOINT_URL_S3` under `env.staging` in `wrangler.jsonc` to that branch's storage address.
3. In Cloudflare → `rnb-staging` → Settings, add its own secrets: `DATABASE_URL` (the **staging** branch),
   `SESSION_SECRET` (a new one), `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`.
   Do not add the Resend or payment keys, so it can never email a customer or take money.

It runs no timed jobs. A branch uses the same monthly database hours as the live site.

### Many people at once

`node tools/dev/load-test.js 200 60` against a **local** copy (it refuses any other address). 28 December 2026:
200 people for 60 seconds, 4,771 requests, none failed, 95% answered within 33 ms. Separately, 200 buyers
raced for 20 tickets: exactly 20 were sold. This measures our code on one computer, not Neon or Cloudflare.

### Cache busting

Cloudflare caches `.css` / `.js` under `public/` as immutable. After changing any of them, **bump the
`?v=` query string** on the affected `<link>` / `<script>` tags in the HTML so visitors pick up the new
files.

## Custom domain

1. Add the domain to Cloudflare (Free plan), copy the DNS records from the current host — **especially the
   MX and TXT records for email** — then change the nameservers at the `.co.zw` registrar.
2. Worker → **Settings → Domains & Routes → Add → Custom domain** for `rnbdancehalllovers.co.zw` and
   `www.rnbdancehalllovers.co.zw`.
3. Set `CANONICAL_HOST` to the canonical domain.

Photos and videos are cached on the custom domain only (not on `workers.dev`).

## Roll-back

1. Identify the last good commit on `cloudflare`.
2. Either:
   - revert the bad commit and push (Workers Builds redeploys), or
   - in the Cloudflare dashboard, redeploy a previous **version** of the Worker.
3. If a schema change is involved, check `SCHEMA_VERSION` and the [backup runbook](runbooks/backup-and-restore.md)
   before rolling the database back.

## Scheduled triggers

Cron is configured in `wrangler.jsonc` (`*/5 * * * *`) and handled in `worker.js`. Locally, use
`npx wrangler dev --test-scheduled` and trigger it with:
`curl "http://localhost:8787/__scheduled?cron=*%2F5+*+*+*+"`.
