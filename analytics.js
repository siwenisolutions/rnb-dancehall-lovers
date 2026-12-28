'use strict';
// Counts the steps that matter in PostHog: sign-up, order started, order paid. Off until POSTHOG_KEY is
// set (PostHog → Project settings → Project API key, EU region).
// Nothing personal leaves: no name, email, phone, address, IP or order reference. The steps of one
// order share a code made from its reference, so PostHog can show how many started orders get paid.
const crypto = require('crypto');
const { later } = require('./db');

const HOST = process.env.POSTHOG_HOST || 'https://eu.i.posthog.com';
const codeOf = (what) => crypto.createHmac('sha256', process.env.SESSION_SECRET || '').update('posthog.' + what).digest('hex').slice(0, 24);

function count(event, id, props = {}) {
  const key = process.env.POSTHOG_KEY;
  if (!key) return null;
  return later(fetch(`${HOST}/capture/`, {
    method: 'POST', signal: AbortSignal.timeout(5000), headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ api_key: key, event, distinct_id: codeOf(id), properties: { ...props, $process_person_profile: false, $geoip_disable: true, $ip: '0.0.0.0' } }),
  }).then((r) => { if (!r.ok) console.warn('[posthog] answered', r.status); }).catch((err) => console.warn('[posthog]', err.message)));
}
const order = (event, o) => count(event, o.ref, { kind: o.kind, paid_with: o.pay_method, usd: o.total_cents / 100, bought_in: o.channel === 'app' ? 'app' : 'website' });
const started = (o) => (o.pay_method === 'test' ? null : order('order started', o));
const paid = (o) => (o.pay_method === 'test' ? null : order('order paid', o));
const signedUp = (b, where) => count('signed up', 'buyer.' + b.id, { where });

module.exports = { started, paid, signedUp };
