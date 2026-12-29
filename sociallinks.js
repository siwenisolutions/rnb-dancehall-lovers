'use strict';
// The social links on a profile in the app: one per company, kept in buyers.links as { instagram: 'https://...' }.
// A person types a username, a phone number or a pasted link; only that company's own address is ever saved.
const HOSTS = {
  instagram: ['instagram.com'], tiktok: ['tiktok.com', 'vm.tiktok.com'], whatsapp: ['wa.me', 'whatsapp.com', 'chat.whatsapp.com'], facebook: ['facebook.com', 'm.facebook.com', 'fb.com'],
  youtube: ['youtube.com', 'm.youtube.com', 'youtu.be'], x: ['x.com', 'twitter.com'], spotify: ['open.spotify.com'],
};
const NAMES = { instagram: 'Instagram', tiktok: 'TikTok', whatsapp: 'WhatsApp', facebook: 'Facebook', youtube: 'YouTube', x: 'X', spotify: 'Spotify' };
const START = { instagram: 'https://www.instagram.com/', tiktok: 'https://www.tiktok.com/@', facebook: 'https://www.facebook.com/', youtube: 'https://www.youtube.com/@', x: 'https://x.com/' };

// The address to save, '' when left empty, or null when it is not one of that company's.
function cleanSocial(kind, value) {
  const s = String(value || '').trim().slice(0, 300);
  if (!s) return '';
  if (kind === 'whatsapp' && /^\+?[\d\s()-]+$/.test(s)) {
    let n = s.replace(/\D/g, '');
    if (/^0\d{9}$/.test(n)) n = '263' + n.slice(1); // a Zimbabwean number written the local way
    return /^[1-9]\d{8,14}$/.test(n) ? 'https://wa.me/' + n : null;
  }
  if (START[kind] && /^@?[\w.-]{2,60}$/.test(s) && !/\.(com|be|me)$/i.test(s)) return START[kind] + s.replace(/^@/, '');
  let u;
  try { u = new URL(/^https?:\/\//i.test(s) ? s : 'https://' + s); } catch { return null; }
  if (u.username || u.password || u.port || !HOSTS[kind].includes(u.hostname.toLowerCase().replace(/^www\./, '')) || u.pathname.length < 2) return null;
  const id = kind === 'facebook' && u.pathname === '/profile.php' ? u.searchParams.get('id') : '';
  if (id && !/^\d+$/.test(id)) return null;
  return 'https://' + u.hostname.toLowerCase() + u.pathname + (id ? '?id=' + id : '');
}
// All of them at once. Someone whose parent looks after the account cannot put a phone number on it.
function cleanLinks(given, { child = false } = {}) {
  const out = {};
  for (const kind of Object.keys(HOSTS)) {
    const url = cleanSocial(kind, given && typeof given === 'object' ? given[kind] : '');
    if (url === null) throw Object.assign(new Error(`That ${NAMES[kind]} link does not look right.`), { status: 400, expose: true });
    if (url && kind === 'whatsapp' && child) throw Object.assign(new Error('WhatsApp can be added from the age of 16.'), { status: 400, expose: true });
    if (url) out[kind] = url;
  }
  return out;
}
module.exports = { cleanSocial, cleanLinks };
