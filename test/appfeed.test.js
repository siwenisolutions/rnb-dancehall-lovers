const test = require('node:test');
const assert = require('node:assert');
const { KEY, goodFilter, goodTrack } = require('../appfeed');

test('post keys: the ones the three apps use pass, anything else does not', () => {
  for (const k of ['u12', 'f3', 't3', 'm5', 'p3-0', 'g0', 'yt--MpTSrN6F-0', 'tt-7301234567890', 'ig-DAbc_12-x']) assert.ok(KEY.test(k), k);
  for (const k of ['', 'u0', 'u', 'p3', 'x1', 'u1 ', "f1' OR 1=1", 'u1790000000000', 'yt-a']) assert.ok(!KEY.test(k), k);
});
test('looks: only plain colour filters are kept', () => {
  assert.strictEqual(goodFilter('contrast(1.2) saturate(1.35) hue-rotate(-10deg)'), 'contrast(1.2) saturate(1.35) hue-rotate(-10deg)');
  for (const f of ['url(#x)', 'none;color:red', 'blur(5px)', 'contrast(1)"><script>']) assert.strictEqual(goodFilter(f), '');
});
test('songs: previews only from Apple Music or Deezer', () => {
  const t = goodTrack(JSON.stringify({ id: 'a1', title: 'Song', artist: 'Singer', url: 'https://audio-ssl.itunes.apple.com/x.m4a', art: 'https://evil.example/x.jpg' }));
  assert.strictEqual(t.art, ''); assert.ok(t.url.includes('apple.com'));
  assert.strictEqual(goodTrack('not json'), null); assert.strictEqual(goodTrack('{"id":"a"}'), null);
});
