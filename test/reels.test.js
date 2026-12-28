'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const src = fs.readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
const reelOf = new Function(`${src.slice(src.indexOf('function reelOf'), src.indexOf("app.get('/api/app', appCors"))}; return reelOf;`)();
test('reads TikTok, Instagram and YouTube links with their words', () => {
  assert.deepEqual(reelOf('https://www.tiktok.com/@rnb/video/7722913257337572628?lang=en The crowd'), { key: 'tt:7722913257337572628', text: 'The crowd' });
  assert.equal(reelOf('instagram.com/reel/DhSnu_nsajr/').key, 'ig:DhSnu_nsajr');
  assert.equal(reelOf('https://www.instagram.com/rnbdancehalllovers/reel/DhSnu_nsajr/').key, 'ig:DhSnu_nsajr');
  assert.equal(reelOf('https://youtube.com/shorts/AW4gc954eG4').key, 'yt:AW4gc954eG4');
});
test('refuses other sites and look-alikes', () => {
  for (const x of ['https://tiktok.com.evil.co/video/7722913257337572628', 'https://vm.tiktok.com/ZM123/', 'javascript:alert(1)', 'hello', 'https://evil.co/instagram.com/reel/DhSnu_nsajr']) assert.equal(reelOf(x), null, x);
});
