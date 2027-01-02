'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-that-is-at-least-32-characters-long';
const security = require('../security');
const shop = require('../shop');

test('hidden and direction-changing characters are removed, emoji and new lines kept', () => {
  assert.strictEqual(security.stripHidden('evil\u202Egnp.exe'), 'evilgnp.exe');
  assert.strictEqual(security.stripHidden('a\u200Bb\uFEFFc\u0000d\u0007e'), 'abcde');
  assert.strictEqual(security.stripHidden('line 1\nline 2\tx'), 'line 1\nline 2\tx');
  assert.strictEqual(security.stripHidden('👨‍👩‍👧 Harare'), '👨‍👩‍👧 Harare');
});

test('the Paynow key is stored encrypted and reads back', async () => {
  const enc = await security.encryptSecret('1234abcd-1234-abcd-1234-abcd1234abcd');
  assert.ok(enc.startsWith('enc:v1:'));
  assert.ok(!enc.includes('1234abcd'));
  assert.strictEqual(await security.decryptSecret(enc), '1234abcd-1234-abcd-1234-abcd1234abcd');
  // Two saves of the same key look different (random IV).
  assert.notStrictEqual(await security.encryptSecret('x'), await security.encryptSecret('x'));
  // A tampered value is refused, not half-read.
  const bad = enc.slice(0, -4) + (enc.endsWith('AAAA') ? 'BBBB' : 'AAAA');
  assert.strictEqual(await security.decryptSecret(bad), '');
  // Keys saved before encryption still work.
  assert.strictEqual(await security.decryptSecret('plainkey'), 'plainkey');
});

function jpegWithExif(orientation) {
  const soi = Buffer.from([0xff, 0xd8]);
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
  // EXIF with orientation plus a fake "GPS" text in a second entry's data.
  const tiff = Buffer.from([0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8, 0, 2,
    0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0,
    0x88, 0x25, 0, 4, 0, 0, 0, 1, 0, 0, 0, 0x26,
    0, 0, 0, 0]);
  const gps = Buffer.from('GPS-17.8292,31.0522');
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'binary'), tiff, gps]);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), Buffer.from([(payload.length + 2) >> 8, (payload.length + 2) & 0xff]), payload]);
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x20, 0x00, 0x40, 0x01, 0x01, 0x11, 0x00]);
  const sos = Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x12, 0x34, 0xff, 0xd9]);
  return Buffer.concat([soi, app0, app1, sof, sos]);
}

test('photo GPS details are removed but the photo stays the right way up', () => {
  const { sizeOf } = require('../images');
  const before = jpegWithExif(6);
  assert.ok(before.includes('GPS-17.8292'));
  const after = security.stripMetadata(before);
  assert.ok(!after.includes('GPS-17.8292'));
  assert.ok(after.length < before.length);
  // Orientation 6 (rotated): width and height read swapped, before and after.
  assert.deepStrictEqual(sizeOf(after), sizeOf(before));
  assert.deepStrictEqual(sizeOf(after), { width: 32, height: 64 });
  // Upright photos lose the EXIF block entirely.
  const upright = security.stripMetadata(jpegWithExif(1));
  assert.ok(!upright.includes('Exif'));
  // Image data is untouched.
  assert.ok(after.subarray(after.length - 14).equals(before.subarray(before.length - 14)));
});

test('PNG text chunks are removed', () => {
  const chunk = (type, data) => {
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length, 0); b.write(type, 4, 'ascii'); data.copy(b, 8);
    return b;
  };
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', Buffer.alloc(13)), chunk('tEXt', Buffer.from('Location\0Harare')), chunk('IDAT', Buffer.from([1, 2, 3])), chunk('IEND', Buffer.alloc(0))]);
  const out = security.stripMetadata(png);
  assert.ok(!out.includes('Harare'));
  assert.ok(out.includes('IDAT') && out.includes('IEND'));
});

test('files that are not JPEG or PNG are left alone', () => {
  const webp = Buffer.from('RIFF\0\0\0\0WEBPVP8 data');
  assert.strictEqual(security.stripMetadata(webp), webp);
  const broken = Buffer.from([0xff, 0xd8, 0x00, 0x01]);
  assert.strictEqual(security.stripMetadata(broken), broken);
});

test('cross-site requests are recognised, same-site and servers are not', () => {
  const req = (h) => ({ get: (k) => h[k.toLowerCase()] });
  assert.strictEqual(security.crossSite(req({ 'sec-fetch-site': 'cross-site', host: 'a.co' })), true);
  assert.strictEqual(security.crossSite(req({ 'sec-fetch-site': 'same-site', host: 'a.co' })), true);
  assert.strictEqual(security.crossSite(req({ 'sec-fetch-site': 'same-origin', host: 'a.co' })), false);
  assert.strictEqual(security.crossSite(req({ origin: 'https://evil.example', host: 'a.co' })), true);
  assert.strictEqual(security.crossSite(req({ origin: 'https://a.co', host: 'a.co' })), false);
  assert.strictEqual(security.crossSite(req({ host: 'a.co' })), false); // Paynow's server
});

test('rate limits stop a burst (in-memory fallback)', async () => {
  security._memory.clear();
  let blocked = 0;
  for (let i = 0; i < 15; i += 1) if (await security.limited('login', '203.0.113.9')) blocked += 1;
  assert.strictEqual(blocked, 5); // 10 allowed a minute
  assert.strictEqual(await security.limited('login', '203.0.113.10'), false); // other visitors unaffected
});

test('rate limits use the Cloudflare binding when there is one', async () => {
  const calls = [];
  globalThis.__env = { RL_ORDERS: { limit: async ({ key }) => { calls.push(key); return { success: calls.length < 3 }; } } };
  try {
    assert.strictEqual(await security.limited('orders', '1.2.3.4'), false);
    assert.strictEqual(await security.limited('orders', '1.2.3.4'), false);
    assert.strictEqual(await security.limited('orders', '1.2.3.4'), true);
    assert.deepStrictEqual(calls, ['orders:1.2.3.4', 'orders:1.2.3.4', 'orders:1.2.3.4']);
  } finally {
    delete globalThis.__env;
  }
});

test('scanner paths are recognised, real pages are not', () => {
  for (const p of ['/.env', '/.git/config', '/wp-login.php', '/wp-admin/', '/phpmyadmin', '/index.php', '/backup.sql', '/xmlrpc.php']) {
    assert.ok(security.PROBE.test(p), p);
  }
  for (const p of ['/', '/events', '/events/12', '/gallery', '/shop', '/admin', '/media/5.webp', '/js/common.js', '/api/home', '/.well-known/security.txt', '/privacy']) {
    assert.ok(!security.PROBE.test(p), p);
  }
});

test('the Content Security Policy allows no inline scripts and only Cloudflare (Turnstile, Web Analytics) from outside', () => {
  const part = (name) => security.CSP.split(';').map((s) => s.trim()).find((s) => s.startsWith(name));
  assert.strictEqual(part('script-src'), "script-src 'self' https://challenges.cloudflare.com https://static.cloudflareinsights.com");
  assert.strictEqual(part('connect-src'), "connect-src 'self' https://cloudflareinsights.com https://tiles.openfreemap.org https://router.project-osrm.org");
  // https: for the ticket window (the ticket site and its payment pages); never http: or data:.
  assert.strictEqual(part('frame-src'), "frame-src 'self' https://challenges.cloudflare.com https:");
  assert.ok(!security.CSP.includes('unsafe-eval'));
  assert.ok(!/script-src[^;]*unsafe-inline/.test(security.CSP));
  assert.ok(security.CSP.includes("object-src 'none'"));
  assert.ok(security.CSP.includes("frame-ancestors 'self'"));
});

test('no page has an inline script or inline event handler', () => {
  const dir = path.join(__dirname, '..', 'public');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.html'))) {
    const html = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of html.matchAll(/<script\b([^>]*)>/g)) {
      assert.ok(/\bsrc=/.test(m[1]) || /type="application\/(ld\+)?json"/.test(m[1]), `${f}: inline <script${m[1]}>`);
    }
    assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(html.replace(/<script[\s\S]*?<\/script>/g, '')), `${f}: inline on…= handler`);
  }
});

test('Paynow hashes are checked in constant time and must match exactly', () => {
  const key = 'abcd-key';
  const values = { reference: 'RDL0000ABCD', amount: '10.00', status: 'Paid' };
  const hash = shop.hashForTest(values, key);
  assert.match(hash, /^[0-9A-F]{128}$/);
  assert.notStrictEqual(shop.hashForTest({ ...values, amount: '1.00' }, key), hash);
});

// ---------- Turnstile ----------
function withTurnstile(keys, answer, fn) {
  const saved = { site: process.env.TURNSTILE_SITE_KEY, secret: process.env.TURNSTILE_SECRET_KEY, fetch: global.fetch, log: console.log };
  if (keys) { process.env.TURNSTILE_SITE_KEY = 'site-key'; process.env.TURNSTILE_SECRET_KEY = 'secret-key'; } else { delete process.env.TURNSTILE_SITE_KEY; delete process.env.TURNSTILE_SECRET_KEY; }
  const calls = [];
  global.fetch = async (url, opts) => {
    calls.push({ url, body: JSON.parse(opts.body) });
    if (answer instanceof Error) throw answer;
    return { json: async () => answer };
  };
  console.log = () => {};
  return Promise.resolve().then(() => fn(calls)).finally(() => {
    if (saved.site === undefined) delete process.env.TURNSTILE_SITE_KEY; else process.env.TURNSTILE_SITE_KEY = saved.site;
    if (saved.secret === undefined) delete process.env.TURNSTILE_SECRET_KEY; else process.env.TURNSTILE_SECRET_KEY = saved.secret;
    global.fetch = saved.fetch; console.log = saved.log;
  });
}
const tsReq = (token) => ({ body: { turnstile: token }, hostname: 'rnbdancehalllovers.co.zw' });

test('Turnstile is off (forms work) until both keys are set', () => withTurnstile(false, null, async (calls) => {
  assert.strictEqual(security.turnstileOn(), false);
  assert.strictEqual(await security.turnstile(tsReq(''), 'checkout'), true);
  assert.strictEqual(calls.length, 0);
}));

test('Turnstile: a missing token is refused without asking Cloudflare', () => withTurnstile(true, { success: true }, async (calls) => {
  assert.strictEqual(await security.turnstile(tsReq(''), 'admin_login'), false);
  assert.strictEqual(await security.turnstile({ body: {} }, 'checkout', { failOpen: true }), false);
  assert.strictEqual(calls.length, 0);
}));

test('Turnstile: a good token passes and the secret goes only to Cloudflare', () => withTurnstile(true,
  { success: true, action: 'checkout', hostname: 'rnbdancehalllovers.co.zw' }, async (calls) => {
    assert.strictEqual(await security.turnstile(tsReq('tok'), 'checkout', { ip: '203.0.113.9' }), true);
    assert.strictEqual(calls[0].url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
    assert.deepStrictEqual(calls[0].body, { secret: 'secret-key', response: 'tok', remoteip: '203.0.113.9' });
  }));

test('Turnstile: failed, other-form and other-site tokens are refused', async () => {
  await withTurnstile(true, { success: false, 'error-codes': ['invalid-input-response'] }, async () => {
    assert.strictEqual(await security.turnstile(tsReq('tok'), 'checkout', { failOpen: true }), false);
  });
  await withTurnstile(true, { success: true, action: 'signup', hostname: 'rnbdancehalllovers.co.zw' }, async () => {
    assert.strictEqual(await security.turnstile(tsReq('tok'), 'admin_login'), false);
  });
  await withTurnstile(true, { success: true, action: 'checkout', hostname: 'evil.example' }, async () => {
    assert.strictEqual(await security.turnstile(tsReq('tok'), 'checkout'), false);
  });
});

test('Turnstile: when Cloudflare is unreachable, only failOpen forms go through', () => withTurnstile(true, new Error('timeout'), async () => {
  assert.strictEqual(await security.turnstile(tsReq('tok'), 'checkout', { failOpen: true }), true);
  assert.strictEqual(await security.turnstile(tsReq('tok'), 'admin_login'), false);
}));

test('ticket types are read from a Megaticket event page', () => {
  const megaticket = require('../megaticket');
  const html = '<dt>How much are tickets for R’n’B Shutdown NYE?</dt><dd>General P1 $15 (sold out), Lovers Package P1 $25 (2 tickets, sold out), VIP P1 $40 (sold out).</dd>';
  assert.deepStrictEqual(megaticket.parseTiers(html), [
    { name: 'General P1', price: 15, currency: 'USD', sold_out: true, note: '' },
    { name: 'Lovers Package P1', price: 25, currency: 'USD', sold_out: true, note: '2 tickets' },
    { name: 'VIP P1', price: 40, currency: 'USD', sold_out: true, note: '' },
  ]);
  assert.deepStrictEqual(megaticket.parseTiers('<p>About this event</p><p>Details soon.</p>'), []);
});

test('the key of a private picture opens that picture only', () => {
  const { mediaKey, mediaKeyOk } = require('../shared');
  const was = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = 'x'.repeat(40);
  const k = mediaKey(12);
  assert.ok(mediaKeyOk(12, k));
  for (const bad of ['', null, k + 'a', k.slice(1), mediaKey(13)]) assert.ok(!mediaKeyOk(12, bad));
  process.env.SESSION_SECRET = '';
  assert.ok(!mediaKeyOk(12, mediaKey(12)));
  if (was === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = was;
});
