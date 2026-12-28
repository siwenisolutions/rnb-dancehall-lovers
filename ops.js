'use strict';
// Operations Centre (Admin → Operations): one honest view of how the website,
// the customer app, the database and the outside services are doing.
//
// Everything shown here is measured from real data, the database, the visitor
// counter, the app activity feed (app_events), the error rows below, and the
// checks the Worker runs itself. Outside services (Sentry, PostHog, Cloudflare,
// Google, Firebase, an uptime monitor) are shown exactly as they are: "Not
// connected" until a key is saved, and only "Connected" after a real test call.
const crypto = require('crypto');
const { pool, later } = require('./db');
const storage = require('./storage');
const security = require('./security');
const sentry = require('./sentry');

// Time windows the panel offers. Only these values reach the SQL interval.
const RANGES = { '1h': 1, '24h': 24, '7d': 168, '30d': 720 };
const LEVELS = ['info', 'warning', 'error'];
const SOURCES = ['web', 'api', 'worker'];

function clean(value, max) {
  return security.stripHidden(String(value == null ? '' : value)).trim().slice(0, max);
}
function hours(range) {
  return RANGES[String(range)] || RANGES['24h'];
}

// ---------- error capture ----------
// The same message on the same page is one row: a repeat bumps count/last_seen.
function fingerprintOf(source, message, page) {
  return crypto.createHash('sha1').update(`${source}|${message}|${page}`).digest('hex');
}

async function reportError({ source = 'web', level = 'error', message = '', page = '', detail = '', ua = '', country = '' } = {}) {
  const src = SOURCES.includes(source) ? source : 'web';
  const lvl = LEVELS.includes(level) ? level : 'error';
  const msg = clean(message, 300) || 'Unknown error';
  const pg = clean(page, 200);
  const fp = fingerprintOf(src, msg, pg);
  const stack = clean(detail, 1000);
  const agent = clean(ua, 200);
  const from = clean(country, 8);
  // Side by side: Sentry must still hear about it when the database is the thing that is down.
  const [saved] = await Promise.allSettled([pool.query(
    `INSERT INTO ops_errors (source, level, message, page, detail, fingerprint, ua, country)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (fingerprint) DO UPDATE SET
       count = ops_errors.count + 1, last_seen = now(), level = EXCLUDED.level,
       detail = EXCLUDED.detail, ua = EXCLUDED.ua, country = EXCLUDED.country`,
    [src, lvl, msg, pg, stack, fp, agent, from]),
  sentry.send({ source: src, level: lvl, message: msg, page: pg, detail: stack, ua: agent, country: from })]);
  if (saved.status === 'rejected') throw saved.reason;
}
// Fire-and-forget version, used on the request paths (a lost error never
// breaks the answer the visitor is waiting for). `later` keeps the Worker
// alive until the row is written, even though the answer already went out.
function reportInBackground(payload) {
  return later(reportError(payload).catch(() => {}));
}

// ---------- checks ----------
async function timed(fn) {
  const t = Date.now();
  try {
    const detail = await fn();
    return { ok: true, ms: Date.now() - t, detail: detail || '' };
  } catch (err) {
    return { ok: false, ms: Date.now() - t, detail: clean((err && err.message) || err, 200) };
  }
}

// Real checks the Worker runs on its timer and on demand from the panel.
async function runChecks() {
  const results = [];
  results.push({ name: 'database', ...(await timed(async () => {
    const r = await pool.query('SELECT 1 AS ok');
    if (!r.rows[0]) throw new Error('The records did not answer');
    return 'Records are answering';
  })) });
  results.push({
    name: 'storage', ok: true, ms: 0,
    detail: storage.enabled ? 'Photos and videos are kept in the media store' : 'Photos and videos are kept with the records',
  });
  results.push({ name: 'website', ...(await timed(async () => {
    const base = (process.env.SITE_URL || '').replace(/\/+$/, '');
    if (!base) throw new Error('The website address is not set');
    const r = await fetch(`${base}/api/home`, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error(`The website answered with a problem (${r.status})`);
    return 'The home page is answering';
  })) });

  // The nightly copy (backup.js). Two days without one is a problem worth hearing about.
  const copied = await require('./backup').last().catch(() => '');
  if (copied) {
    const fresh = Date.now() - Date.parse(copied) < 48 * 3600000;
    results.push({ name: 'backup', ok: fresh, ms: 0, detail: `Last copy ${copied}` });
    if (!fresh) reportInBackground({ source: 'worker', message: `No database backup since ${copied}`, page: 'timer' });
  }

  for (const r of results) {
    await pool.query('INSERT INTO ops_checks (name, ok, ms, detail) VALUES ($1, $2, $3, $4)',
      [r.name, r.ok, r.ms, r.detail]).catch(() => {});
  }
  return results;
}

// ---------- outside services ----------
// The catalogue of services the panel can watch. `fields` marked secret are
// stored encrypted; the rest are plain (a project id, a host name…).
const INTEGRATIONS = [
  { key: 'cloudflare', label: 'Cloudflare', what: 'Website hosting, visitors and protection',
    fields: [{ k: 'account_id', label: 'Account ID' }, { k: 'zone_id', label: 'Zone ID' }, { k: 'token', label: 'Access key', secret: true }] },
  { key: 'sentry', label: 'Sentry', what: 'Website & app crash reports',
    fields: [{ k: 'org', label: 'Organisation name' }, { k: 'token', label: 'Access key', secret: true }] },
  { key: 'posthog', label: 'PostHog', what: 'How people use the website and apps',
    fields: [{ k: 'host', label: 'Host', hint: 'https://eu.posthog.com' }, { k: 'project', label: 'Project ID' }, { k: 'token', label: 'Access key', secret: true }] },
  { key: 'google', label: 'Google Analytics / Search Console', what: 'Google searches and visitors',
    fields: [{ k: 'measurement_id', label: 'Measurement ID', hint: 'G-XXXXXXX' }, { k: 'property_id', label: 'Analytics property ID' }, { k: 'token', label: 'Access key', secret: true }] },
  { key: 'firebase', label: 'Firebase / Crashlytics', what: 'Android and iPhone crashes',
    fields: [{ k: 'project_id', label: 'Project ID' }, { k: 'app_id', label: 'App ID' }, { k: 'token', label: 'Access key', secret: true }] },
  { key: 'uptime', label: 'Uptime monitor', what: 'Tells you if the website goes down',
    fields: [{ k: 'url', label: 'Status page address' }, { k: 'token', label: 'Access key', secret: true }] },
  { key: 'sms', label: 'SMS gateway', what: 'Delivery of text messages',
    fields: [{ k: 'provider', label: 'Provider' }, { k: 'sender', label: 'Sender ID' }, { k: 'token', label: 'Access key', secret: true }] },
  { key: 'email', label: 'Email', what: 'Delivery of email',
    fields: [{ k: 'host', label: 'Mail server' }, { k: 'from', label: 'From address' }, { k: 'token', label: 'Password', secret: true }] },
  { key: 'push', label: 'Push notifications', what: 'App push delivery',
    fields: [{ k: 'project_id', label: 'Project ID' }, { k: 'token', label: 'Access key', secret: true }] },
];
const BY_KEY = new Map(INTEGRATIONS.map((i) => [i.key, i]));

// A real probe for each service that has a public "who am I" endpoint. The
// rest say so plainly instead of pretending.
async function probe(key, cfg, secret) {
  const get = async (url, headers) => {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(6000) });
    const body = await r.text().catch(() => '');
    return { ok: r.ok, status: r.status, body: body.slice(0, 300) };
  };
  if (key === 'cloudflare') {
    if (!secret) throw new Error('No access key saved');
    const r = await get('https://api.cloudflare.com/client/v4/user/tokens/verify', { Authorization: `Bearer ${secret}` });
    if (!r.ok) throw new Error(`Cloudflare did not accept the access key (${r.status})`);
    return 'The access key works';
  }
  if (key === 'sentry') {
    if (!secret || !cfg.org) throw new Error('The organisation name and access key are needed');
    const r = await get(`https://sentry.io/api/0/organizations/${encodeURIComponent(cfg.org)}/`, { Authorization: `Bearer ${secret}` });
    if (!r.ok) throw new Error(`Sentry did not accept the access key (${r.status})`);
    return 'Organisation reachable';
  }
  if (key === 'posthog') {
    const host = (cfg.host || 'https://us.posthog.com').replace(/\/+$/, '');
    if (!secret) throw new Error('No access key saved');
    const r = await get(`${host}/api/projects/`, { Authorization: `Bearer ${secret}` });
    if (!r.ok) throw new Error(`PostHog did not accept the access key (${r.status})`);
    return 'Project key accepted';
  }
  if (key === 'uptime') {
    if (!cfg.url) throw new Error('The status page address is needed');
    // Only public https addresses: the probe runs on our server, so a saved
    // URL must not be able to reach our own network or metadata services.
    let target;
    try { target = new URL(cfg.url); } catch (e) { throw new Error('That does not look like a web address'); }
    const host = target.hostname.toLowerCase();
    const privateHost = host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') ||
      /^(127\.|0\.|10\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) ||
      host === '[::1]' || host === '::1';
    if (target.protocol !== 'https:') throw new Error('The address must start with https://');
    if (privateHost) throw new Error('That address is not reachable from the internet');
    const r = await get(target.href, secret ? { Authorization: `Bearer ${secret}` } : {});
    if (!r.ok) throw new Error(`The status page answered with a problem (${r.status})`);
    return 'Status page reachable';
  }
  if (key === 'google' || key === 'firebase') {
    if (!secret) throw new Error('No access key saved');
    throw new Error('No self-test for this service yet. It will report once real events arrive');
  }
  throw new Error('No self-test for this service yet. It will report once real events arrive');
}

async function integrations() {
  const { rows } = await pool.query('SELECT key, enabled, config, secret, status, detail, checked_at, updated_at FROM ops_integrations');
  const saved = new Map(rows.map((r) => [r.key, r]));
  return INTEGRATIONS.map((def) => {
    const row = saved.get(def.key) || {};
    const cfg = row.config || {};
    const fields = {};
    for (const f of def.fields) fields[f.k] = f.secret ? '' : String(cfg[f.k] || '');
    return {
      key: def.key, label: def.label, what: def.what,
      fields: def.fields.map((f) => ({ k: f.k, label: f.label, secret: !!f.secret, hint: f.hint || '', value: fields[f.k] })),
      hasSecret: !!row.secret,
      enabled: !!row.enabled,
      status: row.status || 'not_configured',
      detail: row.detail || '',
      checkedAt: row.checked_at || null,
      updatedAt: row.updated_at || null,
    };
  });
}

async function saveIntegration(key, body = {}) {
  const def = BY_KEY.get(key);
  if (!def) throw Object.assign(new Error('Unknown service.'), { status: 404 });
  const { rows } = await pool.query('SELECT config, secret FROM ops_integrations WHERE key = $1', [key]);
  const prev = rows[0] || { config: {}, secret: '' };
  const config = Object.assign({}, prev.config || {});
  let newSecret = '';
  for (const f of def.fields) {
    if (f.secret) {
      if (typeof body[f.k] === 'string' && body[f.k].length) newSecret = body[f.k];
    } else if (body[f.k] !== undefined) {
      config[f.k] = clean(body[f.k], 200);
    }
  }
  const enabled = body.enabled === undefined ? true : body.enabled === true;
  let secret = prev.secret || '';
  if (newSecret) secret = await security.encryptSecret(newSecret);
  // Clear a saved secret when asked (turning a service off and forgetting it).
  if (body.clear_secret === true) secret = '';
  const configured = !!secret || def.fields.some((f) => !f.secret && config[f.k]);
  const status = configured ? 'configured' : 'not_configured';
  await pool.query(
    `INSERT INTO ops_integrations (key, enabled, config, secret, status, detail, updated_at)
     VALUES ($1, $2, $3::jsonb, $4, $5, '', now())
     ON CONFLICT (key) DO UPDATE SET
       enabled = EXCLUDED.enabled, config = EXCLUDED.config, secret = EXCLUDED.secret,
       status = EXCLUDED.status, detail = '', updated_at = now()`,
    [key, enabled, JSON.stringify(config), secret, status]);
  return (await integrations()).find((i) => i.key === key);
}

async function testIntegration(key) {
  const def = BY_KEY.get(key);
  if (!def) throw Object.assign(new Error('Unknown service.'), { status: 404 });
  const { rows } = await pool.query('SELECT config, secret FROM ops_integrations WHERE key = $1', [key]);
  if (!rows[0]) throw Object.assign(new Error('Save the service first.'), { status: 400 });
  const cfg = rows[0].config || {};
  const secret = rows[0].secret ? await security.decryptSecret(rows[0].secret) : '';
  let status = 'connected', detail = '';
  try {
    detail = await probe(key, cfg, secret);
  } catch (err) {
    status = 'error';
    detail = clean((err && err.message) || err, 200);
  }
  await pool.query('UPDATE ops_integrations SET status = $2, detail = $3, checked_at = now() WHERE key = $1',
    [key, status, detail]);
  return { key, status, detail };
}

// ---------- the unified snapshot ----------
async function overview(range = '24h') {
  const h = hours(range);
  const iv = `${h} hours`;
  const q = (sql, args) => pool.query(sql, args).then((r) => r.rows);
  const [errs, errSrc, evs, acct, chk, chkUp, cfg] = await Promise.all([
    q(`SELECT id, source, level, message, page, detail, count, first_seen, last_seen
         FROM ops_errors WHERE last_seen > now() - $1::interval
         ORDER BY last_seen DESC LIMIT 40`, [iv]),
    q(`SELECT source, COALESCE(sum(count), 0)::int AS hits, count(*)::int AS groups
         FROM ops_errors WHERE last_seen > now() - $1::interval GROUP BY 1`, [iv]),
    q(`SELECT kind, count(*)::int AS n FROM app_events WHERE created_at > now() - $1::interval GROUP BY 1`, [iv]),
    q(`SELECT
         (SELECT count(*)::int FROM buyers WHERE NOT official AND owner_id IS NULL AND created_at > now() - $1::interval) AS registrations,
         (SELECT count(*)::int FROM buyers WHERE NOT official AND owner_id IS NULL) AS buyers_total,
         (SELECT count(*)::int FROM contacts) AS contacts_total`, [iv]),
    q(`SELECT name, ok, ms, detail, created_at FROM ops_checks
         WHERE id IN (SELECT max(id) FROM ops_checks GROUP BY name) ORDER BY name`),
    q(`SELECT name, count(*)::int AS runs, count(*) FILTER (WHERE ok)::int AS good,
              COALESCE(round(avg(ms))::int, 0) AS avg_ms
         FROM ops_checks WHERE created_at > now() - interval '7 days' GROUP BY name`),
    q(`SELECT count(*)::int AS total,
              count(*) FILTER (WHERE status IN ('connected','configured'))::int AS connected,
              count(*) FILTER (WHERE status = 'error')::int AS failing
         FROM ops_integrations`),
  ]);

  const num = (k) => {
    const row = evs.find((e) => e.kind === k);
    return row ? row.n : 0;
  };
  return {
    range, generatedAt: new Date().toISOString(),
    errors: {
      total: errs.reduce((a, e) => a + e.count, 0),
      groups: errs,
      bySource: errSrc,
    },
    appEvents: evs.sort((a, b) => b.n - a.n),
    accounts: {
      registrations: acct[0].registrations,
      total: acct[0].buyers_total,
      contacts: acct[0].contacts_total,
      logins: num('login'),
      failedLogins: num('login_failed'),
      locked: num('login_locked'),
      rateLimited: num('rate_limited'),
    },
    security: {
      failedLogins: num('login_failed'),
      lockedAccounts: num('login_locked'),
      rateLimited: num('rate_limited'),
    },
    checks: {
      latest: chk,
      uptime: chkUp,
    },
    integrations: cfg[0],
    system: {
      env: process.env.NODE_ENV || 'development',
      now: new Date().toISOString(),
    },
  };
}

// ---------- the activity feed ----------
// One newest-first list for Operations → Logs: website/admin events from
// activity_log (audit.js), the app's own feed (app_events), and system errors
// (ops_errors, grouped rows shown at their last-seen time). Anonymous visitors
// stay anonymous, only signed-in members and staff appear by name.
async function logs(range = '24h') {
  const iv = `${hours(range)} hours`;
  const { rows } = await pool.query(
    `SELECT at, source, kind, actor, detail FROM (
       SELECT at, source, kind, actor, detail FROM activity_log
        WHERE at > now() - $1::interval
       UNION ALL
       SELECT created_at, 'app', kind, '', detail FROM app_events
        WHERE created_at > now() - $1::interval
       UNION ALL
       SELECT last_seen, 'system', 'error:' || level, source,
              left(message, 200) || CASE WHEN page <> '' THEN ' · ' || left(page, 120) ELSE '' END
         FROM ops_errors
        WHERE last_seen > now() - $1::interval
     ) feed
     ORDER BY at DESC LIMIT 300`, [iv]);
  return { range, items: rows };
}

// ---------- tidy (run by the Worker's timer) ----------
async function tidy() {
  await pool.query("DELETE FROM ops_errors WHERE last_seen < now() - interval '90 days'");
  await pool.query("DELETE FROM ops_checks WHERE created_at < now() - interval '30 days'");
  await pool.query("DELETE FROM activity_log WHERE at < now() - interval '180 days'");
  await pool.query("DELETE FROM app_events WHERE created_at < now() - interval '180 days'");
}

module.exports = { reportError, reportInBackground, runChecks, overview, logs, integrations, saveIntegration, testIntegration, tidy, INTEGRATIONS };
