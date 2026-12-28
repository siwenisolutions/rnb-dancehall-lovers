'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { handlesIn, likeOfficial } = require('../people');

test('finds the usernames in a caption', () => {
  assert.deepStrictEqual(handlesIn('With @Ben.Ncube, (@chipo_d) and @ben.ncube.'), ['ben.ncube', 'chipo_d']);
  assert.deepStrictEqual(handlesIn('mail me@example.com or a..@@ nothing'), []);
  assert.strictEqual(handlesIn(Array.from({ length: 40 }, (_, i) => '@p' + i).join(' ')).length, 20);
});

test('nobody can take a name that passes as the official account', () => {
  for (const n of ['rnbdancehalllovers', 'RnB Dancehall Lovers', 'the_dancehall.lover5']) assert.ok(likeOfficial(n), n);
  for (const n of ['dancehall.queen', 'lovers.rock', '']) assert.ok(!likeOfficial(n), n);
});
