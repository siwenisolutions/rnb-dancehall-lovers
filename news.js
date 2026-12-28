'use strict';
// Event news by email (CRM → Contacts → Message everyone), reminders the day before an event,
// stopping them, and what Resend tells us about each email afterwards.
//
// News goes only to people who agreed and have not stopped. It is queued, then sent in the
// background a batch at a time, leaving room in the daily allowance for tickets and login codes.
const crypto = require('crypto');
const express = require('express');
const mail = require('./mail');
const security = require('./security');
const audit = require('./audit');
const push = require('./push');
const { pool, later } = require('./db');

const BATCH = 50;
const DAILY = Number(process.env.NEWS_A_DAY) || 60; // Resend's free plan allows 100 emails a day in all
const FLAG = 'news-work';
const kv = () => (globalThis.__env || {}).FLAGS || null;
const sign = (v) => crypto.createHmac('sha256', process.env.SESSION_SECRET || '').update('stop.' + v).digest('base64url').slice(0, 32);

const stopLink = (email, site) => { const v = Buffer.from(email).toString('base64url'); return `${site}/stop-emails?e=${v}&s=${sign(v)}`; };
function readStop(q) {
  const v = String(q.e || ''), want = Buffer.from(sign(v)), given = Buffer.from(String(q.s || ''));
  return v && want.length === given.length && crypto.timingSafeEqual(want, given) ? Buffer.from(v, 'base64url').toString() : '';
}
async function stop(email, reason) {
  await pool.query('INSERT INTO mail_stopped (email, reason) VALUES (lower($1), $2) ON CONFLICT (email) DO NOTHING', [email, reason]);
  if (reason === 'unsubscribed') await pool.query('UPDATE contacts SET consent = false, updated_at = now() WHERE lower(email) = lower($1)', [email]);
}

const PEOPLE = `SELECT DISTINCT ON (lower(c.email)) lower(c.email) AS email, c.name FROM contacts c
  WHERE c.consent AND c.email <> '' AND NOT EXISTS (SELECT 1 FROM mail_stopped s WHERE s.email = lower(c.email)) ORDER BY lower(c.email), c.id DESC`;

// Sends the next batch. The rows are claimed first, so two runs never email the same person twice.
async function work(site) {
  if (!mail.on()) return 0;
  const { rows: used } = await pool.query("SELECT count(*)::int AS n FROM mail_queue WHERE sent_at > now() - interval '1 day'");
  const room = Math.min(BATCH, DAILY - used[0].n);
  if (room <= 0) return 0;
  const { rows } = await pool.query(
    `UPDATE mail_queue q SET status = 'sent', sent_at = now() FROM mail_jobs j
      WHERE j.id = q.job_id AND (q.job_id, q.email) IN (SELECT job_id, email FROM mail_queue WHERE status = 'waiting' ORDER BY job_id, email LIMIT $1 FOR UPDATE SKIP LOCKED)
      RETURNING q.job_id, q.email, q.name, j.subject, j.body, EXISTS (SELECT 1 FROM mail_stopped s WHERE s.email = q.email) AS stopped`, [room]);
  if (!rows.length) { if (kv()) await kv().delete(FLAG); return 0; }
  const go = rows.filter((r) => !r.stopped);
  try {
    if (!go.length) return 0;
    const ids = await mail.sendMany(go.map((r) => mail.newsEmail({ to: r.email, name: r.name, subject: r.subject, text: r.body, stop: stopLink(r.email, site), site })));
    await pool.query('UPDATE mail_queue q SET resend_id = x.id FROM unnest($1::int[], $2::text[], $3::text[]) AS x(job, email, id) WHERE q.job_id = x.job AND q.email = x.email', [go.map((r) => r.job_id), go.map((r) => r.email), ids]);
    return go.length;
  } catch (err) {
    // Not accepted: back in the queue for the next run.
    await pool.query("UPDATE mail_queue q SET status = 'waiting', sent_at = NULL FROM unnest($1::int[], $2::text[]) AS x(job, email) WHERE q.job_id = x.job AND q.email = x.email AND q.resend_id IS NULL", [go.map((r) => r.job_id), go.map((r) => r.email)]);
    throw err;
  }
}
// The timer runs every 5 minutes; the flag keeps it from waking the database for nothing.
const mayHaveWork = async () => (kv() ? (await kv().get(FLAG)) === '1' : false);

// The day before an event: everyone with a paid ticket, once per order.
async function remind(site) {
  if (!mail.on()) return 0;
  const { rows } = await pool.query(
    `UPDATE orders o SET reminded_at = now() FROM events e
      WHERE e.id = o.event_id AND o.kind = 'ticket' AND o.status IN ('paid', 'sent', 'delivered') AND o.pay_method <> 'test' AND o.email <> '' AND o.reminded_at IS NULL
        AND e.starts_at BETWEEN now() + interval '3 hours' AND now() + interval '30 hours'
        AND NOT EXISTS (SELECT 1 FROM mail_stopped s WHERE s.email = lower(o.email) AND s.reason <> 'unsubscribed')
        AND o.id IN (SELECT id FROM orders WHERE reminded_at IS NULL AND kind = 'ticket' ORDER BY id DESC LIMIT 2000)
      RETURNING o.id, o.email, e.title, e.starts_at, e.venue`);
  const once = [...new Map(rows.map((r) => [`${r.email.toLowerCase()}|${r.title}`, r])).values()];
  for (let i = 0; i < once.length; i += 100) {
    const part = once.slice(i, i + 100);
    try { await mail.sendMany(part.map((r) => mail.reminderEmail(r, site))); } catch (err) {
      await pool.query('UPDATE orders SET reminded_at = NULL WHERE id = ANY($1::int[])', [part.map((r) => r.id)]);
      throw err;
    }
  }
  return once.length;
}

module.exports = function news(app, admin, { httpError, wrap, cleanText, siteUrl, notice }) {
  // ---------- stopping ----------
  app.get('/stop-emails', wrap(async (req, res) => {
    const email = readStop(req.query);
    if (!email) return notice(res, { title: 'That link does not work', text: 'Reply to any of our emails and we will stop them for you.' }, 400);
    notice(res, { title: 'Stop event news?', text: `We will not send event news to ${email} again. Tickets and receipts still arrive.`, button: 'Stop these emails', action: req.originalUrl });
  }));
  app.post('/stop-emails', wrap(async (req, res) => {
    const email = readStop(req.query);
    if (!email) throw httpError(400, 'That link does not work.');
    await stop(email, 'unsubscribed');
    notice(res, { title: 'Done', text: 'You will not get event news by email any more.' });
  }));

  // ---------- what happened to each email (Resend → Webhooks, secret RESEND_WEBHOOK_SECRET) ----------
  app.post('/api/resend/webhook', express.text({ type: '*/*', limit: '100kb' }), wrap(async (req, res) => {
    const secret = process.env.RESEND_WEBHOOK_SECRET || '', id = req.get('svix-id') || '', at = req.get('svix-timestamp') || '';
    if (!secret) throw httpError(404, 'Not found.');
    const want = crypto.createHmac('sha256', Buffer.from(secret.replace(/^whsec_/, ''), 'base64')).update(`${id}.${at}.${req.body}`).digest();
    const good = Math.abs(Date.now() / 1000 - Number(at)) < 300 && (req.get('svix-signature') || '').split(' ').some((s) => {
      const given = Buffer.from(s.split(',')[1] || '', 'base64');
      return given.length === want.length && crypto.timingSafeEqual(given, want);
    });
    if (!good) { security.log('resend_bad_signature', {}); throw httpError(400, 'Bad signature.'); }
    const e = JSON.parse(req.body), d = e.data || {}, to = [].concat(d.to || [])[0] || '';
    const now = { 'email.delivered': 'delivered', 'email.bounced': 'bounced', 'email.complained': 'complained' }[e.type];
    if (now) {
      await pool.query("UPDATE mail_queue SET status = $2 WHERE resend_id = $1 AND status IN ('sent', 'delivered')", [String(d.email_id || ''), now]);
      // An address that does not exist, or a person who marked us as spam, is never written to again.
      if (to && (now === 'complained' || (now === 'bounced' && (d.bounce || {}).type !== 'Transient'))) await stop(to, now);
    }
    res.json({ ok: true });
  }));

  // ---------- CRM ----------
  admin.get('/news', wrap(async (req, res) => {
    const [people, jobs] = await Promise.all([
      pool.query(`SELECT count(*)::int AS n FROM (${PEOPLE}) p`),
      pool.query(`SELECT j.id, j.subject, j.made_by, j.created_at, count(q.*)::int AS total, count(q.*) FILTER (WHERE q.status <> 'waiting')::int AS sent,
          count(q.*) FILTER (WHERE q.status = 'delivered')::int AS delivered, count(q.*) FILTER (WHERE q.status IN ('bounced', 'complained'))::int AS failed
        FROM mail_jobs j LEFT JOIN mail_queue q ON q.job_id = j.id GROUP BY j.id ORDER BY j.id DESC LIMIT 5`)]);
    res.json({ on: mail.on(), phones: push.on(), people: people.rows[0].n, daily: DAILY, jobs: jobs.rows, tracked: !!process.env.RESEND_WEBHOOK_SECRET });
  }));
  // The same message on phones with "Event news" switched on in the Android app.
  admin.post('/news/phones', wrap(async (req, res) => {
    if (!push.on()) throw httpError(400, 'Phone notifications are not connected yet.');
    if (await security.limited('orders', 'phones')) throw httpError(429, 'Please wait a minute before you send another one.');
    const b = req.body || {}, title = cleanText(b.subject, 120, 'The subject'), text = cleanText(b.body, 1000, 'The message');
    if (!title || !text) throw httpError(400, 'Write a subject and a message first.');
    await push.send('news', { title, text, url: `${siteUrl()}/events` });
    audit.log('admin', 'news_phones', req.admin.email, title);
    res.json({ ok: true });
  }));
  admin.post('/news', wrap(async (req, res) => {
    if (!mail.on()) throw httpError(400, 'Email is not connected yet.');
    const b = req.body || {}, subject = cleanText(b.subject, 120, 'The subject'), body = cleanText(b.body, 5000, 'The message');
    if (!subject || !body) throw httpError(400, 'Write a subject and a message first.');
    if (b.test === true) {
      const me = req.admin;
      await mail.sendMany([mail.newsEmail({ to: me.email, name: me.name, subject: `Test: ${subject}`, text: body, stop: stopLink(me.email, siteUrl()), site: siteUrl() })]);
      return res.json({ ok: true, test: me.email });
    }
    const again = await pool.query("SELECT 1 FROM mail_jobs WHERE subject = $1 AND body = $2 AND created_at > now() - interval '1 day'", [subject, body]);
    if (again.rowCount) throw httpError(400, 'This message was already sent today.');
    const { rows } = await pool.query(
      `WITH j AS (INSERT INTO mail_jobs (subject, body, made_by) VALUES ($1, $2, $3) RETURNING id),
            q AS (INSERT INTO mail_queue (job_id, email, name) SELECT j.id, p.email, p.name FROM j, (${PEOPLE}) p RETURNING 1)
       SELECT (SELECT id FROM j) AS id, (SELECT count(*)::int FROM q) AS n`, [subject, body, req.admin.name || req.admin.email]);
    if (kv()) await kv().put(FLAG, '1');
    later(work(siteUrl()).catch((err) => console.warn('[news]', err.message)));
    audit.log('admin', 'news', req.admin.email, `${subject} · ${rows[0].n} people`);
    res.json({ ok: true, people: rows[0].n });
  }));
};
Object.assign(module.exports, { work, mayHaveWork, remind, stopLink, readStop });
