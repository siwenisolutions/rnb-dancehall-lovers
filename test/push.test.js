'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://u:p@localhost/db';
const push = require('../push');

test('push signs in with the service account and writes to a group only', async () => {
  assert.equal(push.on(), false);
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  process.env.FIREBASE_SERVICE_ACCOUNT = JSON.stringify({ project_id: 'p1', client_email: 'x@p1.iam', private_key: privateKey });
  const calls = [], real = global.fetch;
  global.fetch = async (url, o) => { calls.push([String(url), o]); return { ok: true, json: async () => ({ access_token: 'tok' }), text: async () => '' }; };
  try {
    await push.send('news', { title: 'Hi', text: 'There', url: 'https://x.co' });
    await push.send('event-6', { title: 'Hi', text: 'There', url: 'https://x.co' });
  } finally { global.fetch = real; delete process.env.FIREBASE_SERVICE_ACCOUNT; }
  assert.equal(calls.length, 3); // one sign-in for both
  const [h, p, s] = new URLSearchParams(calls[0][1].body).get('assertion').split('.');
  assert.ok(crypto.createVerify('RSA-SHA256').update(`${h}.${p}`).verify(publicKey, s, 'base64url'));
  assert.equal(calls[1][0], 'https://fcm.googleapis.com/v1/projects/p1/messages:send');
  assert.equal(calls[1][1].headers.Authorization, 'Bearer tok');
  assert.equal(JSON.parse(calls[2][1].body).message.topic, 'event-6');
});
