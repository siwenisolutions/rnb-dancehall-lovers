'use strict';
// Sends each error in the Operations log to Sentry too (project rnb-website), so the team is
// told about it, even when the database itself is down. Called only from ops.js.
//
// Nothing personal leaves: emails, phone numbers, ticket codes and order references are
// removed first, and no name, address or IP is ever attached.
const crypto = require('crypto');

const REPEAT_MS = 60 * 1000; // the same error at most once a minute, so a loop can't use up the plan
const lastSent = new Map();

function scrub(value) {
  return String(value == null ? '' : value)
    .replace(/[^\s@"'<>()]+@[^\s@"'<>()]+\.[a-z]{2,}/gi, '[email]')
    .replace(/\?[^\s:)]*/g, '')
    .replace(/\/(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{8,}(?=[/\s:)]|$)/g, '/[code]')
    .replace(/(\/tickets?)\/[^/\s:)]+/g, '$1/[code]')
    .replace(/\+?\d[\d\s-]{7,}\d/g, '[number]');
}

// "at name (file:line:column)" lines, oldest call first, as Sentry expects.
function framesOf(stack) {
  const frames = [];
  for (const line of String(stack || '').split('\n')) {
    const m = /^\s*(?:at\s+)?(?:(.*?)\s*[(@])?((?:https?|file):\/\/.+?|[^\s()]+?):(\d+):(\d+)\)?\s*$/.exec(line);
    if (m) frames.push({ function: m[1] || undefined, filename: scrub(m[2]), lineno: Number(m[3]), colno: Number(m[4]), in_app: !/node_modules|node:/.test(m[2]) });
  }
  return frames.reverse();
}

function parseDsn(dsn) {
  try {
    const u = new URL(dsn);
    return { key: u.username, url: `${u.protocol}//${u.host}/api${u.pathname}/envelope/` };
  } catch { return null; }
}

function buildEvent({ source, level, message, page, detail, ua, country }) {
  const frames = framesOf(detail);
  const [method, path] = /^[A-Z]+ /.test(page) ? page.split(' ') : ['', page];
  const where = scrub(path);
  const event = {
    event_id: crypto.randomUUID().replace(/-/g, ''),
    timestamp: Date.now() / 1000,
    platform: 'javascript',
    level,
    logger: source,
    environment: process.env.NODE_ENV || 'development',
    transaction: `${method} ${where}`.trim(),
    tags: { source, country: country || undefined },
    request: ua ? { headers: { 'User-Agent': ua } } : undefined,
    exception: { values: [{ type: source === 'web' ? 'BrowserError' : 'ServerError', value: scrub(message), stacktrace: frames.length ? { frames } : undefined }] },
  };
  if (!frames.length && detail) event.extra = { detail: scrub(detail) };
  return event;
}

async function send(error) {
  const dsn = parseDsn(process.env.SENTRY_DSN);
  if (!dsn) return false;
  const key = `${error.source}|${error.message}|${error.page}`;
  const now = Date.now();
  if (now - (lastSent.get(key) || 0) < REPEAT_MS) return false;
  if (lastSent.size > 500) lastSent.clear();
  lastSent.set(key, now);
  const event = buildEvent(error);
  const body = [{ event_id: event.event_id, sent_at: new Date().toISOString() }, { type: 'event' }, event].map((x) => JSON.stringify(x)).join('\n');
  const r = await fetch(dsn.url, {
    method: 'POST', body, signal: AbortSignal.timeout(5000),
    headers: { 'Content-Type': 'application/x-sentry-envelope', 'X-Sentry-Auth': `Sentry sentry_version=7, sentry_client=rnb-website/1.0, sentry_key=${dsn.key}` },
  });
  return r.ok;
}

module.exports = { send, scrub, framesOf, buildEvent };
