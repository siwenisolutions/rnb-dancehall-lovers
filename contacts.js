'use strict';

// Visitor contacts.
//
// Visitors share their name and WhatsApp number or email through the
// "Get event updates" prompt on the website, and tick a consent box (the Cyber
// and Data Protection Act asks for consent before you message people).
// Ticket buyers give their name and WhatsApp number in a short step before
// they go to the ticket site (source "tickets"); for them the marketing box is
// optional and unticked, so consent is only recorded when they tick it. People
// who order from the shop also appear, marked "Shop order". The admin panel
// lists everyone, can export a CSV for WhatsApp/email tools, and can delete a
// contact when someone asks to be removed.

const express = require('express');
const crypto = require('crypto');
const security = require('./security');
const audit = require('./audit');

const CONSENT_TEXT = 'I agree to receive event news and offers from RnB Dancehall Lovers by WhatsApp or email. I can ask to stop at any time.';
const INTERESTS = ['events', 'tickets', 'merch', 'photos'];
const SOURCES = { signup: 'Website signup', tickets: 'Ticket buyer', order: 'Shop order', account: 'Account signup' };

module.exports = function contacts(app, admin, d) {
  const { pool, httpError, wrap, cleanText } = d;

  const recent = new Map(); // ip -> [times]
  // Many phones share one address on mobile networks and venue Wi-Fi, so the
  // ticket step (one quick form per buyer) allows more than the signup prompt.
  function limited(ip, max) {
    const now = Date.now();
    const list = (recent.get(ip) || []).filter((t) => now - t < 3600000);
    list.push(now);
    recent.set(ip, list);
    if (recent.size > 5000) recent.clear();
    return list.length > max;
  }

  function cleanPhone(v) {
    let p = String(v || '').replace(/[\s()-]/g, '');
    if (!p) return '';
    if (/^\+?263/.test(p)) p = '0' + p.replace(/^\+?263/, '');
    if (/^07\d{8}$/.test(p)) return p;
    if (/^\+\d{8,15}$/.test(p)) return p; // international numbers are fine too
    throw httpError(400, 'Please type a valid WhatsApp number, e.g. 0771 234 567.');
  }
  function cleanEmail(v) {
    const e = String(v || '').trim().toLowerCase();
    if (!e) return '';
    if (e.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw httpError(400, 'Please type a valid email address.');
    return e;
  }

  // A returning ticket buyer is recognised for good (400 days is the longest a
  // browser keeps a cookie): the cookie is set by this server, so Safari and the
  // in-app browsers keep it when they clear page storage. It only says "this
  // browser already gave its details"; the details stay in the database.
  // (The website's own question, is this browser known or logged in?, is
  // answered by buyers.js at GET /api/buyer.)
  const BUYER_COOKIE = 'rnb_buyer';
  function rememberBuyer(res) {
    res.append('Set-Cookie', `${BUYER_COOKIE}=1; Path=/; Max-Age=34560000; SameSite=Lax; HttpOnly${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`);
  }

  // A signed cookie naming the visitor's contact row: it lets the site greet
  // them by name, fill checkout for them, and offer "create your account" on
  // the Account page. Signed with SESSION_SECRET so nobody can pick an id.
  const VISITOR_COOKIE = 'rnb_visitor';
  const SECRET = process.env.SESSION_SECRET || '';
  function visitorToken(id) {
    if (!SECRET || SECRET.length < 32) return '';
    const payload = 'v.' + id;
    const sig = crypto.createHmac('sha256', SECRET).update('visitor.' + payload).digest('base64url');
    return payload + '.' + sig;
  }
  function rememberVisitor(res, id) {
    const token = visitorToken(id);
    if (!token) return;
    res.append('Set-Cookie', `${VISITOR_COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=34560000; SameSite=Lax; HttpOnly${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`);
  }
  function visitorId(req) {
    const m = /(?:^|;\s*)rnb_visitor=([^;]+)/.exec(req.headers.cookie || '');
    if (!m || !SECRET || SECRET.length < 32) return null;
    try {
      const v = decodeURIComponent(m[1]);
      const i = v.lastIndexOf('.');
      const payload = v.slice(0, i), sig = v.slice(i + 1);
      if (!/^v\.\d+$/.test(payload)) return null;
      const want = crypto.createHmac('sha256', SECRET).update('visitor.' + payload).digest('base64url');
      if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
      return Number(payload.slice(2));
    } catch (e) { return null; }
  }

  // Signing up for event updates also creates a user profile, so the person
  // exists in the app and the account system straight away (a profile they can
  // fill in whenever). Passwordless rows are fine, buyers.js guards the login
  //, and we only add one when they have no account yet. A failure here is
  // logged but never blocks the signup itself.
  async function ensureBuyerProfile({ name, phone, email }) {
    try {
      const found = await pool.query(
        `SELECT 1 FROM buyers WHERE ($1 <> '' AND email = $1) OR ($2 <> '' AND phone = $2) LIMIT 1`,
        [email || '', phone || '']);
      if (found.rowCount) return;
      await pool.query(
        `INSERT INTO buyers (email, name, phone, last_login_at, channel) VALUES ($1, $2, $3, now(), 'web')`,
        [email || null, name || '', phone || '']);
    } catch (e) {
      security.log('signup_profile_failed', { error: String((e && e.message) || e) });
    }
  }

  app.post('/api/contacts', express.json({ limit: '4kb' }), wrap(async (req, res) => {
    const b = req.body || {};
    const ip = d.clientIp(req);
    if (security.crossSite(req)) throw httpError(403, 'Request blocked.');
    if (b.website) { // honeypot field: bots fill it, people never see it
      security.log('bot_trap', { form: 'contacts', ip });
      return res.json({ ok: true });
    }
    if (limited(ip, b.source === 'tickets' ? 60 : 8) || await security.limited('forms', ip)) {
      security.log('forms_rate_limited', { ip });
      throw httpError(429, 'Thanks! You have already signed up from this device.');
    }
    if (!await security.turnstile(req, b.source === 'tickets' ? 'tickets' : 'signup', { ip, failOpen: true })) {
      throw httpError(403, security.TURNSTILE_MESSAGE);
    }
    const name = cleanText(b.name, 80, 'Name');
    if (!name) throw httpError(400, 'Please add your name.');
    const phone = cleanPhone(b.phone);
    const email = cleanEmail(b.email);
    const page = String(b.page || '').slice(0, 200);
    if (b.source === 'tickets') { rememberBuyer(res); return ticketBuyer(res, { name, phone, email, page, consent: b.consent === true }); }
    if (!phone && !email) throw httpError(400, 'Add a WhatsApp number or an email so we can reach you.');
    if (b.consent !== true) throw httpError(400, 'Please tick the box to agree to receive updates.');
    const interests = (Array.isArray(b.interests) ? b.interests : []).filter((i) => INTERESTS.includes(i));
    // One row per person: matching phone or email updates the existing contact.
    const found = await pool.query(
      `SELECT id FROM contacts WHERE (phone <> '' AND phone = $1) OR (email <> '' AND email = $2) LIMIT 1`, [phone, email]);
    let contactId;
    if (found.rowCount) {
      const upd = await pool.query(
        `UPDATE contacts SET name = $2, phone = COALESCE(NULLIF($3, ''), phone), email = COALESCE(NULLIF($4, ''), email),
           interests = $5, consent = true, consent_text = $6, consent_at = now(), page = $7, updated_at = now(), seen = false
         WHERE id = $1 RETURNING id`, [found.rows[0].id, name, phone, email, interests, CONSENT_TEXT, page]);
      contactId = upd.rows[0] && upd.rows[0].id;
    } else {
      const ins = await pool.query(
        `INSERT INTO contacts (name, phone, email, source, interests, consent, consent_text, consent_at, page)
         VALUES ($1, $2, $3, 'signup', $4, true, $5, now(), $6) RETURNING id`, [name, phone, email, interests, CONSENT_TEXT, page]);
      contactId = ins.rows[0] && ins.rows[0].id;
    }
    if (contactId) rememberVisitor(res, contactId);
    await ensureBuyerProfile({ name, phone, email });
    audit.log('web', 'contact', name + (email ? ' · ' + email : phone ? ' · ' + phone : ''), 'Event updates signup' + (page ? ' · ' + page : ''));
    res.json({ ok: true });
  }));

  // Before the ticket site: name and WhatsApp number are needed; agreeing to
  // event news is a separate, optional choice. Not ticking it never removes an
  // agreement the person gave before.
  async function ticketBuyer(res, c) {
    if (!c.phone) throw httpError(400, 'Please add your WhatsApp number.');
    const found = await pool.query(
      `SELECT id FROM contacts WHERE (phone <> '' AND phone = $1) OR (email <> '' AND email = $2) LIMIT 1`, [c.phone, c.email]);
    let contactId;
    if (found.rowCount) {
      const upd = await pool.query(
        `UPDATE contacts SET name = $2, phone = COALESCE(NULLIF($3, ''), phone), email = COALESCE(NULLIF($4, ''), email),
           interests = ARRAY(SELECT DISTINCT unnest(interests || ARRAY['tickets'])),
           consent = consent OR $5, consent_text = CASE WHEN $5 THEN $6 ELSE consent_text END,
           consent_at = CASE WHEN $5 THEN now() ELSE consent_at END, page = $7, updated_at = now(), seen = false
         WHERE id = $1 RETURNING id`, [found.rows[0].id, c.name, c.phone, c.email, c.consent, CONSENT_TEXT, c.page]);
      contactId = upd.rows[0] && upd.rows[0].id;
    } else {
      const ins = await pool.query(
        `INSERT INTO contacts (name, phone, email, source, interests, consent, consent_text, consent_at, page)
         VALUES ($1, $2, $3, 'tickets', ARRAY['tickets'], $4, CASE WHEN $4 THEN $5 ELSE '' END, CASE WHEN $4 THEN now() END, $6) RETURNING id`,
        [c.name, c.phone, c.email, c.consent, CONSENT_TEXT, c.page]);
      contactId = ins.rows[0] && ins.rows[0].id;
    }
    if (contactId) rememberVisitor(res, contactId);
    audit.log('web', 'contact', c.name + (c.email ? ' · ' + c.email : c.phone ? ' · ' + c.phone : ''), 'Ticket details form' + (c.page ? ' · ' + c.page : ''));
    res.json({ ok: true });
  }

  app.get('/api/contacts/consent', (req, res) => res.json({ text: CONSENT_TEXT, interests: INTERESTS }));

  // Who this browser is: the signed visitor cookie points at a contacts row,
  // so the site can greet them, fill checkout and offer to make it an account.
  app.get('/api/visitor', wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const id = visitorId(req);
    if (!id) return res.json({ profile: null });
    const { rows } = await pool.query('SELECT name, phone, email FROM contacts WHERE id = $1', [id]);
    const c = rows[0];
    if (!c) return res.json({ profile: null });
    res.json({ profile: { name: c.name, phone: c.phone || '', email: c.email || '' } });
  }));

  // Signups, account holders, ticket buyers and shop customers together, one
  // row per person. A website signup that also has a profile (or a registered
  // account) is matched on phone or email, so it never lists twice: the row
  // keeps the contact's consent and interests and borrows the account's order
  // details. Shop customers whose phone is already a contact are left out too.
  async function everyone() {
    const { rows } = await pool.query(
      `SELECT 'c' || c.id AS key, c.id, c.name, c.phone, c.email, c.source, c.interests, c.consent, c.consent_at, c.page, c.seen, c.created_at, c.updated_at,
              CASE WHEN b.id IS NULL THEN NULL::int ELSE (SELECT count(*)::int FROM orders o WHERE o.buyer_id = b.id) END AS orders,
              CASE WHEN b.id IS NULL THEN NULL::bigint ELSE (SELECT COALESCE(sum(o.total_cents), 0)::bigint FROM orders o
                WHERE o.buyer_id = b.id AND o.status IN ('paid', 'sent', 'delivered') AND o.pay_method <> 'test') END AS spent_cents,
              b.last_login_at,
              CASE WHEN b.id IS NULL THEN NULL::timestamptz ELSE (SELECT max(o.created_at) FROM orders o WHERE o.buyer_id = b.id) END AS last_order_at,
              COALESCE(b.city, '') AS city, COALESCE(b.address, '') AS address,
              b.id AS buyer_id, b.email AS buyer_email, b.credit_cents
         FROM contacts c
         LEFT JOIN LATERAL (
           SELECT bx.id, bx.email, bx.credit_cents, bx.last_login_at, bx.city, bx.address FROM buyers bx
            WHERE (c.phone <> '' AND bx.phone = c.phone) OR (c.email <> '' AND bx.email = c.email)
            ORDER BY (bx.password_hash IS NOT NULL) DESC, bx.id LIMIT 1
         ) b ON true
       UNION ALL
       SELECT * FROM (
         SELECT DISTINCT ON (o.phone) 'o' || o.id AS key, NULL::int AS id, o.name, o.phone, o.email, 'order' AS source,
                ARRAY[]::text[] AS interests, false AS consent, NULL::timestamptz AS consent_at, '' AS page, true AS seen,
                o.created_at, o.created_at AS updated_at,
                NULL::int AS orders, NULL::bigint AS spent_cents, NULL::timestamptz AS last_login_at, NULL::timestamptz AS last_order_at,
                '' AS city, '' AS address, NULL::int AS buyer_id, NULL::text AS buyer_email, NULL::int AS credit_cents
           FROM orders o
          WHERE o.kind = 'merch' AND NOT EXISTS (SELECT 1 FROM contacts c WHERE c.phone <> '' AND c.phone = o.phone)
          ORDER BY o.phone, o.created_at DESC
       ) shop_customers
       UNION ALL
       SELECT 'b' || b.id AS key, NULL::int AS id, b.name, b.phone, b.email, 'account' AS source,
              ARRAY[]::text[] AS interests, false AS consent, NULL::timestamptz AS consent_at, '' AS page, true AS seen,
              b.created_at, COALESCE(b.last_login_at, b.created_at) AS updated_at,
              (SELECT count(*)::int FROM orders o WHERE o.buyer_id = b.id) AS orders,
              (SELECT COALESCE(sum(o.total_cents), 0)::bigint FROM orders o
                WHERE o.buyer_id = b.id AND o.status IN ('paid', 'sent', 'delivered') AND o.pay_method <> 'test') AS spent_cents,
              b.last_login_at, (SELECT max(o.created_at) FROM orders o WHERE o.buyer_id = b.id) AS last_order_at,
              b.city, b.address, b.id AS buyer_id, b.email AS buyer_email, b.credit_cents
         FROM buyers b
        WHERE NOT EXISTS (SELECT 1 FROM contacts c
                WHERE (c.phone <> '' AND c.phone = b.phone) OR (c.email <> '' AND c.email = b.email))`);
    return rows.sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
  }

  admin.get('/contacts', wrap(async (req, res) => {
    const list = await everyone();
    res.json({ contacts: list, unseen: list.filter((c) => c.source !== 'order' && !c.seen).length });
  }));

  admin.post('/contacts/seen', wrap(async (req, res) => {
    await pool.query('UPDATE contacts SET seen = true WHERE NOT seen');
    res.json({ ok: true });
  }));

  admin.get('/contacts.csv', wrap(async (req, res) => {
    const list = await everyone();
    const esc = (s) => { let v = String(s ?? ''); if (/^[=@\t\r]|^[+-](?![\d\s]+$)/.test(v)) v = `'${v}`; return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
    const lines = ['Name,WhatsApp,Email,Source,Interests,Agreed to updates,Agreed on,Signed up'];
    for (const c of list) {
      lines.push([c.name, c.phone, c.email, SOURCES[c.source] || 'Website signup', (c.interests || []).join('; '),
        c.consent ? 'Yes' : 'No', c.consent_at ? new Date(c.consent_at).toISOString().slice(0, 10) : '', new Date(c.created_at).toISOString().slice(0, 10)].map(esc).join(','));
    }
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="rnb-contacts-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send('﻿' + lines.join('\n'));
  }));

  admin.delete('/contacts/:id', wrap(async (req, res) => {
    const id = d.parseId(req.params.id);
    const r = await pool.query('DELETE FROM contacts WHERE id = $1', [id]);
    if (!r.rowCount) throw httpError(404, 'That contact was already removed.');
    res.json({ ok: true });
  }));
};

module.exports.CONSENT_TEXT = CONSENT_TEXT;
