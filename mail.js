'use strict';
// Every email the website sends, through Resend (resend.com, account infornbdls@gmail.com).
// Off until the Worker secret RESEND_API_KEY is set: nothing is sent and nothing on the pages mentions email.
const qrcode = require('qrcode-generator');

const FROM = 'RnB Dancehall Lovers <tickets@rnbdancehalllovers.co.zw>';
const REPLY_TO = 'infornbdls@gmail.com'; // tickets@ only sends, so answers go to the team's inbox
const on = () => !!process.env.RESEND_API_KEY;
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (cents) => `$${(cents / 100).toFixed(2)}`;
const when = (d) => new Date(d).toLocaleString('en-GB', { timeZone: 'Africa/Harare', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });

// `key` makes a repeat of the same email a no-op at Resend for a day.
async function send({ to, subject, html, text, attachments, key }) {
  const r = await fetch(process.env.RESEND_API_URL || 'https://api.resend.com/emails', {
    method: 'POST', signal: AbortSignal.timeout(10000),
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
    body: JSON.stringify({ from: FROM, to: [to], subject, html, text, reply_to: REPLY_TO, ...(attachments ? { attachments } : {}) }),
  });
  if (!r.ok) throw new Error(`Resend answered ${r.status}: ${(await r.text().catch(() => '')).slice(0, 160)}`);
}

// One look for every email: the logo, a white card, one button.
function page({ site, title, body, button }) {
  return `<!doctype html><html lang="en"><body style="margin:0;background:#F4F4F8;font-family:'DM Sans',Arial,sans-serif;color:#0A0A0F">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F4F4F8"><tr><td align="center" style="padding:28px 14px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#fff;border-radius:24px"><tr><td style="padding:28px">
<img src="${site}/img/logo.png" alt="RnB Dancehall Lovers" width="96" style="display:block;margin:0 0 20px">
<h1 style="font-size:22px;line-height:1.25;margin:0 0 12px">${esc(title)}</h1>
<div style="font-size:15px;line-height:1.55">${body}</div>
${button ? `<p style="margin:24px 0 0"><a href="${esc(button.url)}" style="display:inline-block;background:#B6F54B;color:#0A0A0F;font-weight:700;text-decoration:none;padding:14px 24px;border-radius:999px">${esc(button.label)}</a></p>` : ''}
</td></tr></table>
<p style="font-size:12px;color:#6c6c70;margin:16px 0 0">RnB Dancehall Lovers, ${esc(site.replace(/^https?:\/\//, ''))}</p>
</td></tr></table></body></html>`;
}

const simple = ({ to, subject, site, title, lines, button }) => send({
  to, subject,
  html: page({ site, title, button, body: lines.map((l, i) => `<p style="margin:${i ? '12px' : '0'} 0 0">${esc(l)}</p>`).join('') }),
  text: [title, ...lines, button ? `${button.label}: ${button.url}` : ''].filter(Boolean).join('\n\n'),
});
const SITE = 'https://rnbdancehalllovers.co.zw';
const sendCode = ({ to, code, minutes }) => simple({ to, site: SITE, subject: `${code} is your login code`, title: `Your login code is ${code}`,
  lines: [`It works once, for ${minutes} minutes.`, 'We never ask for this code by phone or WhatsApp. If you are not logging in, change your password.'] });
const sendLoginAlert = ({ to, what, country, site, page: at }) => simple({ to, site, subject: 'New login to your account', title: 'Was this you?',
  lines: [`Someone logged in to your account from ${what}${country ? ` (${country})` : ''} on ${when(new Date())}.`, 'If it was you, there is nothing to do. If not, change your password now.'], button: { label: 'Open my account', url: site + at } });
const sendConfirm = ({ to, link, site }) => simple({ to, site, subject: 'Confirm your email', title: 'Confirm your email',
  lines: ['Tap the button so your tickets and receipts reach the right person.', 'If you did not make an account with us, ignore this email.'], button: { label: 'Confirm my email', url: link } });
const sendGuardian = ({ to, guardian, child, link, site }) => simple({ to, site, subject: `${child} needs your permission`, title: `${child} needs your permission`,
  lines: [`Hello ${guardian}. ${child} is under 16 and wants an RnB Dancehall Lovers account. They gave your email as their parent or guardian.`,
    'We keep their name, email and phone number, and what they buy or post. The account stays closed unless you agree. You can ask us to delete it at any time.'], button: { label: 'Read and decide', url: link } });

// A short plain note, for example "your event is live".
const sendNote = ({ to, subject, lines, site }) => simple({ to, site, subject, title: subject, lines });

// Many emails in one request (at most 100), each with its own text. Gives back Resend's ids in order.
async function sendMany(list) {
  const r = await fetch(`${process.env.RESEND_API_URL || 'https://api.resend.com/emails'}/batch`, {
    method: 'POST', signal: AbortSignal.timeout(20000),
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(list.map(({ to, ...m }) => ({ from: FROM, reply_to: REPLY_TO, to: [to], ...m }))),
  });
  if (!r.ok) throw new Error(`Resend answered ${r.status}: ${(await r.text().catch(() => '')).slice(0, 160)}`);
  return ((await r.json()).data || []).map((x) => x.id);
}
// The news emails: what the team typed, one paragraph per line, and a way to stop.
function newsEmail({ to, name, subject, text, stop, site }) {
  const lines = String(text).split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const hello = name ? `Hello ${name.split(' ')[0]},` : 'Hello,';
  return {
    to, subject, headers: { 'List-Unsubscribe': `<${stop}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    html: page({ site, title: subject, button: { label: 'See events', url: `${site}/events` },
      body: [hello, ...lines].map((l, i) => `<p style="margin:${i ? '12px' : '0'} 0 0">${esc(l)}</p>`).join('') + `<p style="margin:24px 0 0;font-size:12px;color:#6c6c70">You get this because you agreed to event news. <a href="${esc(stop)}" style="color:#6c6c70">Stop these emails</a></p>` }),
    text: [hello, ...lines, `Events: ${site}/events`, `Stop these emails: ${stop}`].join('\n\n'),
  };
}
function reminderEmail(o, site) {
  const title = `See you at ${o.title}`, lines = [when(o.starts_at), o.venue, 'Have your ticket code ready at the door. It is in your ticket email and in your account.'];
  return { to: o.email, subject: `Reminder: ${o.title}`, text: [title, ...lines, `${site}/account?view=payments`].join('\n\n'),
    html: page({ site, title, button: { label: 'See my tickets', url: `${site}/account?view=payments` }, body: lines.map((l, i) => `<p style="margin:${i ? '12px' : '0'} 0 0">${esc(l)}</p>`).join('') }) };
}

function sendReset({ to, link, site }) {
  return send({
    to, subject: 'Choose a new password',
    html: page({ site, title: 'Choose a new password', button: { label: 'Choose a new password', url: link },
      body: '<p style="margin:0">Tap the button to choose a new password for your account. It works once, for one hour.</p><p style="margin:12px 0 0">If you did not ask for this, ignore this email. Your password stays the same.</p>' }),
    text: `Choose a new password for your RnB Dancehall Lovers account (works once, for one hour):\n${link}\n\nIf you did not ask for this, ignore this email.`,
  });
}

// The order's tickets, each with the QR the door scans, or the receipt for merch and credit.
function orderEmail(o, tickets, site) {
  const items = Array.isArray(o.items) ? o.items : [];
  const lines = items.map((i) => `${i.qty || 1} x ${i.name}${i.size ? ` (${i.size})` : ''}`);
  const isTicket = o.kind === 'ticket';
  const title = isTicket ? `You are going to ${o.event_title}` : o.kind === 'credit' ? 'Your credit has been added' : 'We have your payment';
  const attachments = [];
  let body = isTicket ? `<p style="margin:0">${esc(when(o.event_starts))}<br>${esc(o.event_venue)}</p><p style="margin:12px 0 0">Show each code at the door. Each one lets one person in, once.</p>` : '';
  tickets.forEach((t, n) => {
    const q = qrcode(0, 'M');
    q.addData(`${site}/ticket/${encodeURIComponent(t.code)}`); q.make();
    attachments.push({ filename: `ticket-${n + 1}.gif`, content: q.createDataURL(6, 12).split(',')[1], content_id: `ticket-${n + 1}` });
    body += `<div style="margin:18px 0 0;padding:16px;background:#F4F4F8;border-radius:18px;text-align:center"><img src="cid:ticket-${n + 1}" width="200" alt="Ticket ${esc(t.code)}" style="display:block;margin:0 auto 8px"><b>${esc(t.tier_name || 'Ticket')}</b><br>${esc(t.code)}</div>`;
  });
  body += `<p style="margin:18px 0 0">${lines.map(esc).join('<br>')}</p><p style="margin:10px 0 0"><b>Paid ${money(o.total_cents)}</b><br>Order ${esc(o.ref)}</p>`;
  return {
    to: o.email, key: `order-${o.ref}`, attachments: attachments.length ? attachments : undefined,
    subject: isTicket ? `Your tickets: ${o.event_title}` : `Receipt for order ${o.ref}`,
    html: page({ site, title, body, button: { label: isTicket ? 'See my tickets' : 'See my order', url: `${site}/account?view=payments` } }),
    text: [title, isTicket ? `${when(o.event_starts)}\n${o.event_venue}` : '', ...tickets.map((t) => `${t.tier_name || 'Ticket'}: ${t.code}\n${site}/ticket/${encodeURIComponent(t.code)}`), ...lines, `Paid ${money(o.total_cents)}`, `Order ${o.ref}`].filter(Boolean).join('\n\n'),
  };
}

// Sent once per paid order. The row is claimed first, so two payment messages at once still send one email.
async function sendOrder(pool, id, site) {
  if (!on()) return false;
  const claim = await pool.query("UPDATE orders SET mailed_at = now() WHERE id = $1 AND mailed_at IS NULL AND email <> '' AND pay_method <> 'test' RETURNING id", [id]);
  if (!claim.rowCount) return false;
  try {
    const { rows } = await pool.query('SELECT o.*, e.title AS event_title, e.starts_at AS event_starts, e.venue AS event_venue FROM orders o LEFT JOIN events e ON e.id = o.event_id WHERE o.id = $1', [id]);
    const t = await pool.query("SELECT code, tier_name FROM tickets WHERE order_id = $1 AND status = 'sold' ORDER BY id", [id]);
    await send(orderEmail(rows[0], t.rows, site));
    return true;
  } catch (err) {
    await pool.query('UPDATE orders SET mailed_at = NULL WHERE id = $1', [id]).catch(() => {});
    throw err;
  }
}

module.exports = { on, send, sendNote, sendMany, sendReset, sendCode, sendLoginAlert, sendConfirm, sendGuardian, sendOrder, orderEmail, newsEmail, reminderEmail };
