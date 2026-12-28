'use strict';
// Pesepay (pesepay.com): Visa and Mastercard in US dollars. The buyer types the card on
// Pesepay's own page, never on ours. Every answer is encrypted with the shop's own key
// (AES-256-CBC, the start value is the first 16 characters of that key, as in Pesepay's library).
const crypto = require('crypto');

const API = process.env.PESEPAY_API_URL || 'https://api.pesepay.com/api/payments-engine';
const WAITING = ['INITIATED', 'PROCESSING', 'PENDING', 'PARTIALLY_PAID'];

const KEY_OK = (key) => /^[\x21-\x7e]{32}$/.test(key || '');
function seal(key, data) {
  const c = crypto.createCipheriv('aes-256-cbc', Buffer.from(key), Buffer.from(key.slice(0, 16)));
  return Buffer.concat([c.update(JSON.stringify(data), 'utf8'), c.final()]).toString('base64');
}
function unseal(key, payload) {
  const c = crypto.createDecipheriv('aes-256-cbc', Buffer.from(key), Buffer.from(key.slice(0, 16)));
  return JSON.parse(Buffer.concat([c.update(String(payload || ''), 'base64'), c.final()]).toString('utf8'));
}
async function ask(s, method, path, data) {
  const res = await fetch(API + path, {
    method,
    headers: { authorization: s.pesepayId, accept: 'application/json', ...(data ? { 'content-type': 'application/json' } : {}) },
    body: data ? JSON.stringify({ payload: seal(s.pesepayKey, data) }) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(String(body.message || `Pesepay answered ${res.status}`).slice(0, 200)), { refused: res.status < 500 });
  return unseal(s.pesepayKey, body.payload);
}

// Buyers are only ever sent to Pesepay itself.
function isPesepay(url) {
  try { const u = new URL(url); return u.protocol === 'https:' && /(^|\.)pesepay\.com$/i.test(u.hostname); } catch { return false; }
}

async function start(s, { ref, cents, reason, returnUrl, resultUrl }) {
  const r = await ask(s, 'POST', '/v1/payments/initiate', {
    amountDetails: { amount: cents / 100, currencyCode: 'USD' }, reasonForPayment: reason, transactionType: 'BASIC', merchantReference: ref, returnUrl, resultUrl,
  });
  if (!r.referenceNumber || !isPesepay(r.redirectUrl)) throw new Error('Pesepay sent an answer we could not check.');
  return { reference: String(r.referenceNumber), url: r.redirectUrl };
}

// What Pesepay itself says about a payment: { status: paid | pending | failed | cancelled, cents, ref }.
async function check(s, reference) {
  const r = await ask(s, 'GET', `/v1/payments/check-payment?referenceNumber=${encodeURIComponent(reference)}`);
  if (String(r.referenceNumber) !== String(reference)) throw new Error('Pesepay answered about another payment.');
  const v = String(r.transactionStatus || '').toUpperCase(), a = r.amountDetails || {};
  return {
    status: v === 'SUCCESS' ? 'paid' : WAITING.includes(v) || !v ? 'pending' : v === 'CANCELLED' ? 'cancelled' : 'failed',
    cents: a.currencyCode === 'USD' ? Math.round(Number(a.amount) * 100) : 0,
    ref: r.merchantReference || '',
  };
}

module.exports = { start, check, isPesepay, seal, unseal, KEY_OK };
