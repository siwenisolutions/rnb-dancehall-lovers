'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { cleanSocial, cleanLinks } = require('../sociallinks');

test('usernames, numbers and pasted links become the company\'s own address', () => {
  assert.strictEqual(cleanSocial('instagram', '@rnbdancehalllovers'), 'https://www.instagram.com/rnbdancehalllovers');
  assert.strictEqual(cleanSocial('tiktok', 'https://www.tiktok.com/@rnbdancehalllovers?_r=1&_t=ZS'), 'https://www.tiktok.com/@rnbdancehalllovers');
  assert.strictEqual(cleanSocial('whatsapp', '0771 234 567'), 'https://wa.me/263771234567');
  assert.strictEqual(cleanSocial('whatsapp', '+27 82 123 4567'), 'https://wa.me/27821234567');
  assert.strictEqual(cleanSocial('whatsapp', 'https://whatsapp.com/channel/0029Vb6xj0D47Xe6bVFhv92q'), 'https://whatsapp.com/channel/0029Vb6xj0D47Xe6bVFhv92q');
  assert.strictEqual(cleanSocial('facebook', 'https://www.facebook.com/share/1A3VTjE7bg/?mibextid=x'), 'https://www.facebook.com/share/1A3VTjE7bg/');
  assert.strictEqual(cleanSocial('facebook', 'facebook.com/profile.php?id=1000&x=1'), 'https://facebook.com/profile.php?id=1000');
  assert.strictEqual(cleanSocial('youtube', 'rnb.lovers'), 'https://www.youtube.com/@rnb.lovers');
  assert.strictEqual(cleanSocial('x', ''), '');
});
test('another address is refused', () => {
  for (const [k, v] of [['instagram', 'https://evil.co/instagram.com'], ['instagram', 'https://instagram.com.evil.co/a'], ['tiktok', 'javascript:alert(1)'], ['x', 'https://x.com@evil.co/a'], ['spotify', 'somebody'], ['whatsapp', '123'], ['instagram', 'instagram.com'], ['facebook', 'https://facebook.com/profile.php?id="><b>']]) assert.strictEqual(cleanSocial(k, v), null, k + ' ' + v);
  assert.throws(() => cleanLinks({ instagram: 'https://evil.co/a' }), /Instagram link/);
  assert.throws(() => cleanLinks({ whatsapp: '0771234567' }, { child: true }), /age of 16/);
  assert.deepStrictEqual(cleanLinks({ x: 'radley', nonsense: 'https://evil.co', whatsapp: '' }), { x: 'https://x.com/radley' });
  assert.deepStrictEqual(cleanLinks('junk'), {});
});
