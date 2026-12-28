# Runbook — backup & restore

Two things hold state and both need protecting:

1. **Neon Postgres** — all records (events, media metadata, orders, contacts, admins, settings).
2. **Object storage** — the actual photo and video bytes (bucket `rnb-media`).

Static site code lives in Git and needs no separate backup.

## Nightly copy (backup.js)

At 03:10 Harare time the Worker copies every table (visitor counting aside), encrypts it with a key made
from `SESSION_SECRET`, and keeps it for 14 days in the `FLAGS` KV namespace as `backup:YYYY-MM-DD`.
Operations → checks shows the last one and reports an error when it is over two days old. Photos and videos
are not in it (see Media).

Restore into an **empty** database (a new Neon branch or project). The tool refuses one that has data:

```bash
npx wrangler kv key get --binding FLAGS --remote "backup:2026-12-28" > copy.bin
SESSION_SECRET=... DATABASE_URL="$TARGET" TARGET_URL="$TARGET" node tools/restore-backup.js copy.bin
```

Tested on 28 December 2026 with local data: every table came back with the same rows.

## Database (Neon)

Neon keeps a **restore window** on its plans; confirm the current window for the project (Neon → project →
**Restores / History**). Restores can be done to a **new branch**, which is the safe way to test.

### Test a restore (do this at least once)

1. Neon dashboard → the `rnb-dancehall-lovers` project.
2. Create a branch restored to a point in time (`Restore` / `Branch from history`).
3. Point a **local** `DATABASE_URL` (`.dev.vars`) at the restored branch and run the app locally.
4. Confirm data looks right, then delete the test branch.

### Restore production

1. Choose the target timestamp.
2. Restore to a new branch, verify, then either promote it or copy the data back — **do not** overwrite the
   main branch without a checkpoint.
3. After restoring, confirm `SCHEMA_VERSION` in `settings` matches the deployed `db.js` (the 6-hourly job
   re-applies the schema if it is behind).

## Media (object storage)

- The bucket is S3-compatible state, separate from the database. Verify the provider's durability/backup
  guarantees for the plan in use.
- **The site's own copy is the backup of record** for imported sources: photos pulled from Google Drive are
  stored here, so the site never depends on Drive staying available.
- For an off-site copy, periodically mirror the bucket (e.g. `aws s3 sync` with the same
  `AWS_ENDPOINT_URL_S3`, key and bucket) to cold storage.

### Recover a single deleted photo

1. Check whether the object still exists in the bucket.
2. If the source is a Drive folder that is still linked, re-run the import for that event
   (Admin → Events → Photos → *Check for new photos now*), or remove the id from `drive_removed` to allow
   a re-import.
3. Otherwise restore the object from the bucket backup/mirror.

## Settings & secrets

- Secrets (`SESSION_SECRET`, `DATABASE_URL`, Paynow keys, etc.) live in Cloudflare, not in the database.
  Keep a **sealed** record of them in the team password manager — losing `SESSION_SECRET` logs everyone out
  and clears the stored Paynow key.
- Editable website text and the legal/compliance register live in the `settings` table, so they are covered
  by the database backup.
- Export a copy of the **Contacts CSV** from the admin panel periodically for an independent record.

## Before any risky change

1. Note the current commit and `SCHEMA_VERSION`.
2. Take/confirm a database restore point.
3. Deploy during low traffic.
4. Keep the previous Worker version available for an instant roll-back (see
   [../deployment.md](../deployment.md#roll-back)).
