'use strict';
// Notifications on phones, through Firebase (project rnb-dancehall-lovers). Off until the Worker secret
// FIREBASE_SERVICE_ACCOUNT holds the project's service account file (Firebase → Project settings →
// Service accounts → Generate new private key).
//
// Messages go to a group, never to one named phone, so nothing about anyone's phone is stored here:
//   news        phones where someone switched on "Event news" in the app
//   event-<id>  phones of people holding a ticket for that event (the app joins by itself)
const crypto = require('crypto');
const { pool } = require('./db');

const account = () => { try { const a = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || ''); return a.private_key && a.client_email && a.project_id ? a : null; } catch { return null; } };
const on = () => !!account();
const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

let kept = { token: '', until: 0 };
async function accessToken(a) {
  if (kept.until > Date.now()) return kept.token;
  const now = Math.floor(Date.now() / 1000);
  const claim = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: a.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })}`;
  const jwt = `${claim}.${crypto.createSign('RSA-SHA256').update(claim).sign(a.private_key, 'base64url')}`;
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', signal: AbortSignal.timeout(15000), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }).toString() });
  if (!r.ok) throw new Error(`Firebase login answered ${r.status}`);
  const j = await r.json();
  kept = { token: j.access_token, until: Date.now() + 50 * 60000 };
  return kept.token;
}

async function send(topic, { title, text, url }) {
  const a = account();
  if (!a) throw new Error('Firebase is not connected');
  const r = await fetch(`https://fcm.googleapis.com/v1/projects/${a.project_id}/messages:send`, {
    method: 'POST', signal: AbortSignal.timeout(15000), headers: { Authorization: `Bearer ${await accessToken(a)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: { topic, data: { title: title.slice(0, 120), text: text.slice(0, 1000), url }, android: { priority: 'HIGH', ttl: '86400s' } } }),
  });
  if (!r.ok) throw new Error(`Firebase answered ${r.status}: ${(await r.text().catch(() => '')).slice(0, 160)}`);
}

// The day before an event, once: everyone whose app holds a ticket for it.
async function remind(site) {
  if (!on()) return 0;
  const { rows } = await pool.query(`UPDATE events SET push_reminded_at = now() WHERE push_reminded_at IS NULL AND starts_at BETWEEN now() + interval '3 hours' AND now() + interval '30 hours'
    RETURNING id, title, venue, to_char(starts_at AT TIME ZONE 'Africa/Harare', 'FMDay HH24:MI') AS at`);
  for (const e of rows) {
    try { await send(`event-${e.id}`, { title: `See you at ${e.title}`, text: `${e.at}, ${e.venue}. Have your ticket code ready at the door.`, url: `${site}/events/${e.id}` }); } catch (err) {
      await pool.query('UPDATE events SET push_reminded_at = NULL WHERE id = $1', [e.id]);
      throw err;
    }
  }
  return rows.length;
}

module.exports = { on, send, remind };
