'use strict';
// Many people at once, against a LOCAL copy (never the live site: it would use up the database's hours).
//   node tools/dev/load-test.js [people] [seconds]
// Each person opens pages and the app's data over and over, with a short pause to read.
const base = process.env.BASE || 'http://127.0.0.1:8787';
if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(base + '/')) { console.error('Local copies only.'); process.exit(1); }
const people = Number(process.argv[2]) || 200, seconds = Number(process.argv[3]) || 60;
const STEPS = ['/', '/api/home', '/events', '/api/events', '/shop', '/api/shop', '/gallery', '/api/app', '/api/app/feed', '/account', '/api/buyer'];
const times = {}, bad = {};
const until = Date.now() + seconds * 1000;
async function person(n) {
  await new Promise((r) => setTimeout(r, Math.random() * 3000));
  for (let i = n; Date.now() < until; i++) {
    const p = STEPS[i % STEPS.length], t = performance.now();
    try {
      const r = await fetch(base + p, { headers: { 'CF-Connecting-IP': `10.0.${n >> 8}.${n & 255}` } });
      await r.arrayBuffer();
      (times[p] = times[p] || []).push(performance.now() - t);
      if (!r.ok) bad[`${p} ${r.status}`] = (bad[`${p} ${r.status}`] || 0) + 1;
    } catch (err) { bad[`${p} ${err.message}`] = (bad[`${p} ${err.message}`] || 0) + 1; }
    await new Promise((r) => setTimeout(r, 1000 + Math.random() * 3000));
  }
}
Promise.all(Array.from({ length: people }, (_, n) => person(n))).then(() => {
  const at = (l, q) => Math.round(l.sort((a, b) => a - b)[Math.min(l.length - 1, Math.floor(l.length * q))]);
  const all = Object.values(times).flat();
  for (const [p, l] of Object.entries(times)) console.log(p.padEnd(16), String(l.length).padStart(5), 'middle', at(l, 0.5), 'ms, slowest 5% over', at(l, 0.95), 'ms');
  console.log(`${people} people, ${all.length} requests in ${seconds}s: middle ${at(all, 0.5)} ms, slowest 5% over ${at(all, 0.95)} ms, failed ${Object.values(bad).reduce((a, b) => a + b, 0)}`, bad);
});
