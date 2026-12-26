'use strict';
// Activity log for Operations → Logs: one row per notable event — sign-ups,
// sign-ins, page entries, orders, admin and Operations changes — so the team
// can see what happened and when, on the website and in the app.
//
// Writes are fire-and-forget through `later` (the answer never waits on the
// row), and nothing secret is ever stored: no passwords, keys, cookies or
// card details — call sites pass an email/name and a short description only.
const { pool, later } = require('./db');
const security = require('./security');

const SOURCES = ['web', 'app', 'admin', 'system'];

// source: 'web' | 'app' | 'admin' | 'system'
// kind:   short machine word, e.g. 'register', 'login', 'page', 'order'
// actor:  who — an email, a name, or '' for anonymous/system events
// detail: a short human description (path, order ref, provider…)
function log(source, kind, actor = '', detail = '') {
  const src = SOURCES.includes(source) ? source : 'web';
  later(pool.query(
    'INSERT INTO activity_log (source, kind, actor, detail) VALUES ($1, $2, $3, $4)',
    [
      src,
      security.stripHidden(String(kind)).slice(0, 40),
      security.stripHidden(String(actor)).slice(0, 160),
      security.stripHidden(String(detail)).slice(0, 300),
    ]).catch(() => {}));
}

module.exports = { log };
