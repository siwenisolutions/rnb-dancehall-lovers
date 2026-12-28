# Runbook — authentication & access

Covers admin logins, password resets, lockouts and buyer sessions. Implementation: `auth.js` (admins),
`buyers.js` (customers), `security.js` (rate limits, Turnstile, headers).

## Admin accounts

- Email + password. Passwords are hashed with **scrypt** (N=16384, r=8, p=1, 16-byte random salt) and
  compared in constant time.
- Password rules: at least 10 characters, not a common password, not containing the email.
- On a **brand-new database** the first admin is created from the site's contact email (or `ADMIN_EMAIL`)
  with `ADMIN_PASSWORD` as a **temporary** password that must be changed at first login.

### Password reset (forgotten password)

1. Set the Worker secret `ADMIN_RESET_PASSWORD` (10+ characters) in Cloudflare. Optionally set
   `ADMIN_RESET_EMAIL` to pick which account.
2. At the next 6-hourly job it becomes a **one-time temporary password** for that account.
3. The admin logs in with it and is forced to choose a new password.
4. **Remove the secret afterwards.** The same value is never applied twice.

### Lockouts

- 5 wrong passwords → the account locks for 15 minutes, then 30, then 60 as failures continue.
- Cloudflare rate limits add: 10 login attempts/minute per address, and 10 failures/15 minutes per address.
- "Log out everywhere" and changing the password end all other sessions.

### Two-step login (twofactor.js)

- Admin → Account → **Two-step login**: scan with an authenticator app, then keep the 10 recovery codes.
  A code can also be sent to the login's own email. Every code works once; wrong codes count towards the lock.
- **Required for every staff login from 2 January 2027** (`STAFF_2FA_FROM` in `server.js`). Until it is on, only
  the Account page works. Setting `ADMIN_RESET_PASSWORD` also turns it off for that login.
- Customers can turn on the same thing under Settings. A login from a new device is announced by email.

### Sessions

Signed `__Host-` cookie (`HttpOnly; Secure; SameSite=Strict`), 12 hours, or 30 days with
"keep me logged in". Expired temporary logins are refused.

## Buyer sessions

`GET /api/buyer` only reports whether the browser has the `rnb_buyer` cookie (HttpOnly, 400 days). The
cookie holds no personal data and is set after a ticket-details form is saved.

## Hardening checklist

- [ ] Add the Worker secret `TURNSTILE_SECRET_KEY` to enforce server-side bot checks.
- [ ] Put **Cloudflare Access (Zero Trust)** in front of `/admin` and `/api/admin` with one-time email
      codes (free plan supports up to 50 users).
- [ ] Remove admin logins that are no longer used (one was auto-created at first start and never used).
- [ ] Make the GitHub repository private, enable secret scanning, and protect the `cloudflare` branch.

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| "Wrong email or password" always | Intended (no account enumeration) | Check the email/`admins` table directly |
| "Account paused" | Locked after failed attempts | Wait out the lock, or clear the failure counter |
| Everyone logged out | `SESSION_SECRET` changed | Re-enter the Paynow key (it is encrypted with the same secret) |
| Turnstile box appears for everyone | Cloudflare unsure / key mismatch | Verify site key (var) and secret key (secret) match |
