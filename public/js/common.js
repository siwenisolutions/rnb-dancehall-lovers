/* Shared by every public page: header, footer, data helpers, event cards, lightbox. */
(function () {
  'use strict';

  var TZ = 'Africa/Harare';
  var DEFAULTS = {
    contact_email: 'rnbdancehalllovers@rnbdancehalllovers.co.zw',
    phone: '+263 771 674 200',
    address: '20 San Marco Harare, Zimbabwe',
    instagram_url: 'https://www.instagram.com/rnbdancehalllovers/',
    facebook_url: '', tiktok_url: '', youtube_url: '',
    whatsapp_url: 'https://whatsapp.com/channel/0029Vb6xj0D47Xe6bVFhv92q',
    ticket1_label: 'Get Tickets', ticket1_url: '',
    ticket2_label: '', ticket2_url: ''
  };

  // The admin panel's Website text preview (see edit-mode.js).
  // The server marks the preview with <meta name="rnb-edit"> (no inline scripts: see the Content Security Policy).
  var EDIT = !!document.querySelector('meta[name="rnb-edit"]');
  window.RNB_EDIT = EDIT;

  // An invite link carries ?ref=<handle> (see Invite friends on the account
  // page). Keep it so a later sign-up can credit the member who sent the link.
  try {
    var ref = new URLSearchParams(location.search).get('ref');
    if (ref) localStorage.setItem('rnb_ref', String(ref).slice(0, 40));
  } catch (e) { /* invite tracking is optional */ }

  // Count this page view (no cookies; see visits.js on the server).
  if (!EDIT) try {
    var hit = JSON.stringify({ p: location.pathname, r: document.referrer });
    if (navigator.sendBeacon) navigator.sendBeacon('/api/hit', hit);
    else fetch('/api/hit', { method: 'POST', body: hit, keepalive: true });
  } catch (e) { /* counting is optional */ }

  // Report a page error to the Operations Centre (Admin → Operations), so a
  // broken script or failed request shows up without opening a console. At
  // most a handful per page view, each message once, and never in the preview.
  if (!EDIT) (function () {
    var sent = 0, seen = {};
    function report(level, message, detail) {
      if (sent >= 5) return;
      var msg = String(message || '').slice(0, 300);
      if (!msg) return;
      var key = level + '|' + msg;
      if (seen[key]) return;
      seen[key] = 1; sent++;
      try {
        var body = JSON.stringify({ level: level, message: msg, page: location.pathname, detail: String(detail || '').slice(0, 600) });
        if (navigator.sendBeacon) navigator.sendBeacon('/api/report', body);
        else fetch('/api/report', { method: 'POST', body: body, keepalive: true });
      } catch (e) { /* reporting is optional */ }
    }
    window.addEventListener('error', function (e) {
      // A failed image or script has no message, only a target.
      if (e && e.message) report('error', e.message, (e.filename || '') + ':' + (e.lineno || 0) + ':' + (e.colno || 0));
      else if (e && e.target && e.target.tagName) report('error', 'Failed to load ' + e.target.tagName.toLowerCase(), String(e.target.src || e.target.href || '').slice(-140));
    }, true);
    window.addEventListener('unhandledrejection', function (e) {
      var r = e && e.reason;
      report('error', (r && r.message) || String(r || 'Unhandled promise rejection'), (r && r.stack) || '');
    });
  })();

  // Website words set in the admin panel (Website text). The server puts them
  // in the page as JSON; t(key) returns one.
  var TEXT = {};
  try { TEXT = JSON.parse((document.getElementById('rnb-text') || {}).textContent || '{}'); } catch (e) { TEXT = {}; }
  // In the preview each word comes with invisible markers naming its key,
  // so edit-mode.js can make it tappable wherever the scripts put it.
  function t(key) {
    var v = TEXT[key] !== undefined ? TEXT[key] : '';
    return EDIT && v ? '\uE000' + key + '\uE001' + v + '\uE002' : v;
  }

  // Tiny DOM builder. Text is always set with textContent, never innerHTML,
  // so anything typed in the admin panel is shown as plain text.
  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k === 'style') node.setAttribute('style', v);
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), v);
        else node.setAttribute(k, v === true ? '' : v);
      });
    }
    (children || []).forEach(function (c) {
      if (c === null || c === undefined || c === false) return;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return node;
  }

  // Emojis (often pasted from Instagram captions) are left out of event and
  // photo text on the website; the admin panel keeps the words as typed.
  var EMOJI = /(?:[\u2600-\u27BF\u2B00-\u2BFF\u2300-\u23FF\uFE0F\u200D\u20E3]|\uD83C[\uDDE6-\uDDFF]|[\uD83C-\uD83E][\uDC00-\uDFFF])/g;
  var PLAIN_KEYS = { title: 1, venue: 1, description: 1, caption: 1, event_title: 1, name: 1 };
  function plain(v) {
    return String(v).replace(EMOJI, '').replace(/[ \t]{2,}/g, ' ').replace(/^[ \t]+|[ \t]+$/gm, '').replace(/^\s*[*•\-–]+\s*|\s*[*]+\s*$/g, '').trim();
  }
  function cleanData(o) {
    if (Array.isArray(o)) return o.map(cleanData);
    if (o && typeof o === 'object') {
      Object.keys(o).forEach(function (k) {
        o[k] = PLAIN_KEYS[k] && typeof o[k] === 'string' ? plain(o[k]) : cleanData(o[k]);
      });
    }
    return o;
  }
  function api(path) {
    return fetch(path, { headers: { Accept: 'application/json' } }).then(function (r) {
      if (!r.ok) throw new Error('Request failed: ' + r.status);
      return r.json();
    }).then(cleanData);
  }

  // The visitor's own profile: set when they joined "Get event updates" or
  // bought tickets, kept in a signed cookie on this browser. Checkout fills
  // itself in from it and the Account page offers to make it a real account.
  var visitorP = api('/api/visitor').then(function (d) { return d && d.profile ? d.profile : null; }).catch(function () { return null; });
  // A logged-in buyer's own account details come first, then what this browser remembers.
  function fillFromVisitor() {
    return fetch('/api/buyer', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }).then(function (d) {
      var a = d && d.account;
      return a && a.name ? { name: a.name, phone: a.phone, email: a.email } : fromVisitor();
    });
  }
  function fromVisitor() {
    return visitorP.then(function (v) {
      if (!v) return null;
      return { name: v.name || '', phone: v.phone || '', email: v.email || '' };
    });
  }

  function mediaUrl(id, thumb) {
    // The home page's own photos are plain paths (/img/p1.jpg …); anything
    // else is a media id served from /media. Pass the paths straight through.
    if (typeof id === 'string' && id.charAt(0) === '/') return id;
    return '/media/' + encodeURIComponent(id) + '.webp' + (thumb ? '?size=thumb' : '');
  }

  function fmt(iso, opts) {
    var o = { timeZone: TZ };
    Object.keys(opts).forEach(function (k) { o[k] = opts[k]; });
    return new Intl.DateTimeFormat('en-GB', o).format(new Date(iso));
  }
  function fmtDay(iso) { return fmt(iso, { day: '2-digit' }); }
  function fmtMonth(iso) { return fmt(iso, { month: 'short' }); }
  function fmtLong(iso) {
    return fmt(iso, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' }) +
      ' · ' + fmt(iso, { hour: 'numeric', minute: '2-digit', hour12: true });
  }

  function safeLink(url) {
    try {
      var u = new URL(url);
      return (u.protocol === 'https:' || u.protocol === 'http:') ? u.toString() : '';
    } catch (e) { return ''; }
  }

  // Line icons shown to the left of each menu item.
  var NAV_ICONS = {
    home: '<path d="M3 11l9-8 9 8v10h-6v-6H9v6H3z"/>',
    ticket: '<path d="M3 8a2 2 0 0 0 2-2h14a2 2 0 0 0 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 0-2 2H5a2 2 0 0 0-2-2v-2a2 2 0 0 0 0-4z"/><path d="M14 6v12" stroke-dasharray="2 2"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/>',
    bag: '<path d="M6 7h12l1 14H5z"/><path d="M9 7V6a3 3 0 0 1 6 0v1"/>',
    user: '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/>',
    star: '<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>'
  };

  // ---------- header ----------
  function renderHeader() {
    var header = document.querySelector('header[data-site]');
    if (!header) return;
    var links = [['/', t('nav_home') || 'Home', 'home'], ['/events', t('nav_events'), 'calendar'], ['/gallery', t('nav_gallery'), 'image'], ['/shop', t('nav_shop'), 'bag'], ['/account', 'Account', 'user']];
    // The page you are on is marked in the menu (an event's own page counts
    // as Events, a product page as Shop).
    var path = location.pathname.replace(/\/index\.html$/, '/').replace(/\.html$/, '').replace(/\/+$/, '') || '/';
    function isHere(href) {
      if (href === '/') return path === '/';
      if (href === '/events') return path === '/events' || path === '/event' || path.indexOf('/events/') === 0;
      if (href === '/gallery') return path === '/gallery' || path === '/explore' || path === '/reels';
      if (href === '/account') return path === '/account' || path === '/settings';
      return path === href || path.indexOf(href + '/') === 0;
    }
    var nav = el('nav', { class: 'nav-links', id: 'navLinks' }, links.map(function (l) {
      var ic = el('span', { class: 'nav-ic', 'aria-hidden': 'true' });
      ic.innerHTML = '<svg viewBox="0 0 24 24">' + NAV_ICONS[l[2]] + '</svg>';
      var a = el('a', { href: l[0] }, [ic, el('span', { text: l[1] })]);
      if (isHere(l[0])) { a.classList.add('is-active'); a.setAttribute('aria-current', 'page'); }
      return a;
    }));
    // The panel opens with the RNB logo, then the links, then the visitor's
    // own profile at the foot.
    nav.insertBefore(el('a', { class: 'nav-brand', href: '/', 'aria-label': t('site_name') }, [
      el('img', { src: '/img/logo.png', alt: '', width: '42', height: '34' })
    ]), nav.firstChild);
    // The phone menu closes with the visitor's own profile. It is filled in the
    // first time the menu opens (GET /api/buyer), so the page load stays light.
    var profile = el('a', { class: 'nav-profile', href: '/account' }, [
      el('span', { class: 'np-av', 'aria-hidden': 'true' }),
      el('span', { class: 'np-txt' }, [
        el('b', { class: 'np-name', text: 'Sign in' }),
        el('span', { class: 'np-sub', text: 'Your tickets & orders' })
      ])
    ]);
    profile.querySelector('.np-av').innerHTML = '<svg viewBox="0 0 24 24">' + NAV_ICONS.user + '</svg>';
    nav.appendChild(profile);

    var burger = el('button', { class: 'burger', id: 'burgerBtn', 'aria-label': 'Toggle menu', 'aria-expanded': 'false' },
      [el('span'), el('span'), el('span')]);
    var scrim = el('div', { class: 'nav-scrim', 'aria-hidden': 'true' });
    header.appendChild(el('div', { class: 'nav' }, [
      el('a', { class: 'logo', href: '/' }, [el('img', { src: '/img/logo.png', alt: t('site_name'), width: '60', height: '49' })]),
      nav,
      el('div', { class: 'nav-cta' }),
      burger
    ]));
    document.body.appendChild(scrim);

    var profileLoaded = false;
    function loadProfile() {
      if (profileLoaded) return;
      profileLoaded = true;
      api('/api/buyer').then(function (d) {
        var acct = d && d.account;
        if (!d || !d.known || !acct) return;
        var name = String(acct.name || '').trim();
        var email = String(acct.email || '').trim();
        profile.querySelector('.np-name').textContent = name || email || 'My account';
        profile.querySelector('.np-sub').textContent = name && email ? email : (email || 'Signed in');
        var av = profile.querySelector('.np-av');
        av.classList.add('has-user');
        av.textContent = (name || email || '?').trim().charAt(0).toUpperCase();
      }).catch(function () { /* the menu still works without it */ });
    }
    function setMenu(open) {
      nav.classList.toggle('is-open', open);
      burger.classList.toggle('is-open', open);
      burger.setAttribute('aria-expanded', open ? 'true' : 'false');
      scrim.classList.toggle('is-open', open);
      document.body.classList.toggle('menu-open', open);
      if (open) loadProfile();
    }
    burger.addEventListener('click', function () { setMenu(!nav.classList.contains('is-open')); });
    scrim.addEventListener('click', function () { setMenu(false); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') setMenu(false); });
    nav.querySelectorAll('a').forEach(function (a) {
      a.addEventListener('click', function (e) {
        // Move the marker to the tapped item straight away, so it shows where
        // you are going while the next page loads.
        if (!(e.ctrlKey || e.metaKey || e.shiftKey || e.button === 1)) {
          nav.querySelectorAll('a').forEach(function (b) { b.classList.toggle('is-active', b === a); });
        }
        setMenu(false);
      });
    });

    // A live countdown to the next event, in a red bar above the header. The
    // bar is built only when there is an upcoming event, so with nothing on the
    // calendar the header and every page look exactly as they do without it.
    api('/api/events').then(function (d) {
      var ev = (d.upcoming || [])[0];
      if (!ev || !ev.starts_at) return;
      var target = Date.parse(ev.starts_at);
      if (isNaN(target)) return;
      var nums = {};
      function unit(key, label) {
        var b = el('b', { text: '00' });
        nums[key] = b;
        return el('span', { class: 'pb-unit' }, [b, el('i', { text: label })]);
      }
      var bar = el('div', { class: 'promo-bar' }, [
        el('div', { class: 'pb-shade' }),
        el('div', { class: 'pb-in' }, [
          el('span', { class: 'pb-title', text: ev.title || 'Next event' }),
          el('span', { class: 'pb-count' }, [
            unit('d', 'Days'), unit('h', 'Hours'), unit('m', 'Minutes'), unit('s', 'Seconds')
          ]),
          el('a', { class: 'pb-btn', href: '/events/' + ev.id, text: 'Get tickets' })
        ])
      ]);
      // The bar wears the event's own banner, under a dark shade so the text reads.
      if (ev.cover_media_id) bar.style.backgroundImage = "url('" + mediaUrl(ev.cover_media_id) + "')";
      document.body.insertBefore(bar, header);
      document.body.classList.add('has-promo');
      function pad(n) { return (n < 10 ? '0' : '') + n; }
      function tick() {
        var ms = Math.max(0, target - Date.now());
        nums.d.textContent = pad(Math.floor(ms / 864e5));
        nums.h.textContent = pad(Math.floor(ms / 36e5) % 24);
        nums.m.textContent = pad(Math.floor(ms / 6e4) % 60);
        nums.s.textContent = pad(Math.floor(ms / 1e3) % 60);
      }
      tick();
      setInterval(tick, 1000);
      // On phones the bar is narrow, so the event title and the countdown take
      // turns, swapping every few seconds (see the ≤700px rules in site.css).
      setInterval(function () { bar.classList.toggle('is-alt'); }, 4000);
    }).catch(function () { /* the countdown is a bonus, never break the page */ });

    var hero = document.querySelector('.hero');
    function onScroll() {
      var threshold = hero ? hero.offsetHeight - 80 : 40;
      header.classList.toggle('is-scrolled', window.scrollY > threshold);
    }
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }

  // ---------- social icons ----------
  var SOCIALS = [
    ['instagram_url', 'ig', 'Instagram'], ['facebook_url', 'fb', 'Facebook'], ['tiktok_url', 'tt', 'TikTok'],
    ['whatsapp_url', 'wa', 'WhatsApp channel'], ['youtube_url', 'yt', 'YouTube']
  ];
  var ICONS = {
    ig: '<rect x="3" y="3" width="18" height="18" rx="5.5" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="4.2" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="17.4" cy="6.6" r="1.3" fill="currentColor"/>',
    fb: '<path fill="currentColor" d="M13.6 21v-7.7h2.6l.4-3h-3V8.4c0-.9.3-1.5 1.5-1.5h1.6V4.2c-.3 0-1.2-.1-2.3-.1-2.3 0-3.9 1.4-3.9 4v2.2H7.9v3h2.6V21z"/>',
    tt: '<path fill="currentColor" d="M16.2 3c.4 2.2 1.8 3.7 4.1 3.9v3.2a7.4 7.4 0 0 1-4.1-1.3v6.1a6 6 0 1 1-6-6c.3 0 .7 0 1 .1v3.3a2.8 2.8 0 1 0 2 2.6V3z"/>',
    wa: '<path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" d="M4.2 19.8l1.1-3.9a8.2 8.2 0 1 1 3 2.9z"/><path fill="currentColor" d="M9.3 7.6c.2-.4.4-.4.7-.4h.5c.2 0 .4.1.5.4l.7 1.6c.1.2 0 .4-.1.6l-.5.6c-.1.1-.1.3 0 .5a6 6 0 0 0 2.6 2.4c.2.1.3.1.5-.1l.6-.7c.1-.2.3-.2.5-.1l1.6.8c.2.1.3.2.3.4v.5c0 .3-.1.6-.4.8a2.5 2.5 0 0 1-2.1.4 7.6 7.6 0 0 1-5.3-5.1c-.2-.8 0-1.5.4-2z"/>',
    yt: '<rect x="2.5" y="5.5" width="19" height="13" rx="4" fill="currentColor"/><path fill="#fff" d="M10.2 9.2v5.6l4.8-2.8z"/>'
  };
  function icon(name) {
    var span = document.createElement('span');
    span.className = 'soc-ic';
    span.setAttribute('aria-hidden', 'true');
    // Fixed markup from ICONS above, never from the admin panel.
    span.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20">' + ICONS[name] + '</svg>';
    return span;
  }

  // ---------- footer ----------
  function renderFooter(s) {
    var footer = document.querySelector('footer[data-site]');
    if (!footer) return;
    s = Object.assign({}, DEFAULTS, s || {});
    footer.textContent = '';

    var socials = SOCIALS
      .filter(function (x) { return safeLink(s[x[0]]); })
      .map(function (x) {
        return el('a', { class: 'soc soc-' + x[1], href: safeLink(s[x[0]]), target: '_blank', rel: 'noopener', 'aria-label': x[2], title: x[2] }, [icon(x[1])]);
      });

    var tel = s.phone ? '+263' + s.phone.replace(/\D/g, '').replace(/^(263|0)/, '') : '';
    if (s.phone) sitePhone = s.phone;
    var contact = [el('h4', { text: t('footer_contact') })];
    if (s.contact_email) {
      // mailto: only works when the device has an email app set up, so also
      // offer Gmail in the browser and a copy button.
      var email = s.contact_email;
      var copyBtn = el('button', { type: 'button', class: 'mail-opt', text: 'Copy' });
      copyBtn.addEventListener('click', function () {
        var done = function () { copyBtn.textContent = 'Copied!'; setTimeout(function () { copyBtn.textContent = 'Copy'; }, 2000); };
        if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(email).then(done, function () { RnbUI.copyBox('Copy this email address', email); });
        else RnbUI.copyBox('Copy this email address', email);
      });
      contact.push(el('a', { href: 'mailto:' + email, text: email, style: 'word-break:break-all;' }));
      contact.push(el('div', { class: 'mail-opts' }, [
        el('a', { class: 'mail-opt', href: 'mailto:' + email, text: 'Email app' }),
        el('a', { class: 'mail-opt', href: 'https://mail.google.com/mail/?view=cm&fs=1&to=' + encodeURIComponent(email), target: '_blank', rel: 'noopener', text: 'Gmail' }),
        copyBtn
      ]));
    }
    if (s.phone) contact.push(el('a', { href: 'tel:' + tel, text: s.phone }));
    var buttons = [];
    if (safeLink(s.instagram_url)) {
      buttons.push(el('a', { class: 'btn btn-cta', href: safeLink(s.instagram_url), target: '_blank', rel: 'noopener', text: '@rnbdancehalllovers →' }));
    }
    // Only tickets still on sale (the home page passes them in), each saying
    // where it is so people pick the right country.
    (s.ticket_links || []).forEach(function (tk) {
      var url = tk.event_id ? '/events/' + tk.event_id + '?tickets=1' : safeLink(tk.url);
      if (!url) return;
      var where = [tk.place || tk.title, tk.when].filter(Boolean).join(' · ');
      buttons.push(el('a', { class: 'btn btn-outline btn-ticket', href: url }, [
        (tk.flag || tk.country) ? el('span', { class: 'flag', 'aria-hidden': 'true' }, [biEl('pin')]) : null,
        el('span', { class: 'bt-txt' }, [
          el('b', { text: tk.label + (tk.country ? ' · ' + tk.country : '') }),
          where ? el('small', { text: where }) : null
        ]),
        el('span', { class: 'bt-arrow', 'aria-hidden': 'true', text: '→' })
      ]));
    });
    contact.push(el('div', { class: 'footer-buttons', style: 'margin-top:14px;' }, buttons));
    if (!EDIT) contact.push(el('button', { type: 'button', class: 'updates-link', text: 'Get event updates on WhatsApp', onclick: function () { openUpdates(true); } }));

    footer.appendChild(el('div', { class: 'wrap' }, [
      el('div', { class: 'footer-grid' }, [
        el('div', { class: 'footer-col footer-brand' }, [
          el('div', { class: 'logo' }, [el('img', { src: '/img/logo.png', alt: t('site_name'), style: 'width:60px;' })]),
          el('div', { class: 'footer-socials' }, socials),
          el('p', { text: t('site_name') + (s.address ? ' · ' + s.address : '') })
        ]),
        el('div', { class: 'footer-col' }, [
          el('h4', { text: t('footer_events') }),
          el('a', { href: '/events#upcoming', text: t('footer_upcoming') }),
          el('a', { href: '/gallery', text: t('footer_gallery') }),
          el('a', { href: '/shop', text: t('footer_shop') }),
          el('a', { href: '/gallery?category=experience', text: t('footer_experience') })
        ]),
        el('div', { class: 'footer-col' }, [
          el('h4', { text: t('footer_visit') }),
          el('a', { href: 'https://maps.google.com/?q=' + encodeURIComponent(s.address || ''), target: '_blank', rel: 'noopener', text: s.address || 'Harare, Zimbabwe' })
        ]),
        el('div', { class: 'footer-col' }, contact)
      ]),
      el('div', { class: 'footer-bottom' }, [
        el('span', { text: '© ' + new Date().getFullYear() + ' ' + t('site_name') + '. All rights reserved.' + (t('footer_place') ? ' · ' + t('footer_place') : '') }),
        el('nav', { class: 'footer-legal', 'aria-label': 'Policies' }, [
          el('a', { href: '/terms', 'data-link': 'lnk_footer_terms', text: 'Terms of Use' }),
          el('a', { href: '/privacy', 'data-link': 'lnk_footer_privacy', text: 'Privacy & Cookies' }),
          el('a', { href: '/returns', 'data-link': 'lnk_footer_returns', text: 'Tickets, Returns & Refunds' })
        ])
      ])
    ]));
    applyLinkOverrides(s);
  }

  // Admin → Details: tapping a link on the live page and typing a new address
  // stores it under link_overrides ({"lnk_home_hero1": "https://…"}); every
  // element marked data-link picks its address up from here.
  function applyLinkOverrides(s) {
    var raw = s && s.link_overrides;
    if (!raw) return;
    var map;
    try { map = JSON.parse(raw); } catch (e) { return; }
    if (!map || typeof map !== 'object') return;
    document.querySelectorAll('[data-link]').forEach(function (a) {
      var k = a.getAttribute('data-link');
      if (map[k]) a.setAttribute('href', String(map[k]));
    });
  }

  // The event's flyers: its poster, plus the tickets and tables flyers when
  // it has them. Tapping a flyer goes where it says (event page, ticket site,
  // table booking).
  function flyersOf(ev) {
    var page = '/events/' + ev.id, out = [{ kind: 'main', id: ev.cover_media_id, href: page }];
    if (ev.tickets_flyer_id) out.push({ kind: 'tickets', id: ev.tickets_flyer_id, href: page + '?tickets=1', tag: t('flyer_tag_tickets') || 'Tickets' });
    if (ev.tables_flyer_id) out.push({ kind: 'tables', id: ev.tables_flyer_id, href: page, tag: t('flyer_tag_tables') || 'Tables' });
    return out;
  }
  function flyerStrip(ev, thumb) {
    var flyers = flyersOf(ev);
    var strip = el('div', { class: 'flyer-strip' });
    flyers.forEach(function (f) {
      var a = el('a', { class: 'poster flyer ' + (f.id ? 'ph media' : 'empty'), href: f.href, 'aria-label': ev.title + (f.tag ? ': ' + f.tag : '') },
        f.id ? [] : [el('span', { text: ev.title })]);
      if (f.id) a.style.backgroundImage = "url('" + mediaUrl(f.id, thumb) + "')";
      if (f.tag) a.appendChild(el('span', { class: 'flyer-tag', text: f.tag }));
      strip.appendChild(a);
    });
    var wrap = el('div', { class: 'flyers' + (flyers.length > 1 ? ' many' : '') }, [strip]);
    if (flyers.length > 1) {
      var dots = el('div', { class: 'flyer-dots', 'aria-hidden': 'true' }, flyers.map(function (f, i) { return el('span', { class: i ? '' : 'on' }); }));
      wrap.appendChild(dots);
      strip.addEventListener('scroll', function () {
        var i = Math.round(strip.scrollLeft / Math.max(1, strip.clientWidth));
        [].forEach.call(dots.children, function (d, j) { d.className = j === i ? 'on' : ''; });
      }, { passive: true });
    }
    return wrap;
  }
  // What the ticket page needs to know about an event.
  function ticketInfo(ev, ticketText) {
    return { url: ev.ticket_url, eventId: ev.id, title: ev.title, onsite: ev.ticket_price_cents > 0, venue: ev.venue || '', tiers: ev.tiers || null,
      when: ev.starts_at ? fmtDay(ev.starts_at) + ' ' + fmtMonth(ev.starts_at) : '', dateLine: ev.starts_at ? fmtLong(ev.starts_at) : '', ticketText: ticketText };
  }
  function eventButtons(ev, cls, ticketText) { return ticketActions(ticketInfo(ev, ticketText), cls); }

  // ---------- event card ----------
  function eventCard(ev) {
    var upcoming = new Date(ev.starts_at) > new Date(Date.now() - 12 * 3600e3);
    return photoCard({
      url: upcoming ? ev.ticket_url : '', eventId: ev.id, title: ev.title,
      onsite: upcoming && ev.ticket_price_cents > 0,
      when: fmtDay(ev.starts_at) + ' ' + fmtMonth(ev.starts_at), photo: ev.cover_media_id, link: '/events/' + ev.id,
      fallbackText: upcoming ? 'See details' : 'See photos',
      tags: [upcoming && safeLink(ev.ticket_url) ? { text: 'Tickets on sale', cls: 'new', ic: 'ticket' } : null],
      meta: [['clock', timeOf(ev.starts_at)], ['pin', ev.venue]],
      pill: fmtDay(ev.starts_at) + ' ' + fmtMonth(ev.starts_at)
    });
  }

  // ---------- lightbox ----------
  var lb, lbImg, lbCap, lbDl, lbShare, lbNote, lbItems = [], lbIndex = 0;
  var IC_DL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>';
  var IC_SHARE = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M8.2 10.8 15.8 6.2M8.2 13.2l7.6 4.6"/></svg>';
  function jpgUrl(id, download) { return '/media/' + encodeURIComponent(id) + '.jpg' + (download ? '?dl=1' : ''); }
  function photoPage(p) { return location.origin + '/gallery'; } // event pages close once the event ends
  // Share: the photo itself where the phone allows it (WhatsApp, Instagram,
  // etc.), otherwise a link to the event's page, otherwise copy the link.
  function sharePhoto() {
    var p = lbItems[lbIndex];
    if (!p) return;
    var title = p.event_title || t('site_name');
    var link = photoPage(p);
    function note(text) { lbNote.textContent = text; lbNote.hidden = false; setTimeout(function () { lbNote.hidden = true; }, 2500); }
    function shareLink() {
      if (navigator.share) return navigator.share({ title: title, text: title, url: link });
      if (navigator.clipboard) return navigator.clipboard.writeText(link).then(function () { note('Link copied'); });
      note(link);
      return Promise.resolve();
    }
    var go = (window.File && navigator.canShare)
      ? fetch(jpgUrl(p.id)).then(function (r) { return r.blob(); }).then(function (blob) {
        var file = new File([blob], 'RnB-Dancehall-Lovers-' + p.id + '.jpg', { type: 'image/jpeg' });
        if (navigator.canShare({ files: [file] })) return navigator.share({ files: [file], title: title, text: title + ' · ' + link });
        return shareLink();
      })
      : shareLink();
    go.catch(function (err) { if (!err || err.name !== 'AbortError') shareLink().catch(function () {}); });
  }
  function ensureLightbox() {
    if (lb) return;
    lbImg = el('img', { alt: '' });
    lbCap = el('figcaption');
    lb = el('div', { class: 'lightbox', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Photo viewer' }, [
      el('figure', null, [lbImg, lbCap, el('div', { class: 'lb-actions' }, [
        lbDl = el('a', { class: 'lb-act', href: '#', download: '' }),
        lbShare = el('button', { class: 'lb-act', type: 'button', onclick: sharePhoto }),
        lbNote = el('span', { class: 'lb-note', hidden: true, 'aria-live': 'polite' })
      ])]),
      el('button', { class: 'lb-close', 'aria-label': 'Close', text: '×', onclick: closeLightbox }),
      el('button', { class: 'lb-prev', 'aria-label': 'Previous photo', text: '‹', onclick: function () { showLightbox(lbIndex - 1); } }),
      el('button', { class: 'lb-next', 'aria-label': 'Next photo', text: '›', onclick: function () { showLightbox(lbIndex + 1); } })
    ]);
    lb.addEventListener('click', function (e) { if (e.target === lb) closeLightbox(); });
    // Swipe left/right to move between photos on phones.
    var touchX = null;
    lb.addEventListener('touchstart', function (e) { touchX = e.touches.length === 1 ? e.touches[0].clientX : null; }, { passive: true });
    lb.addEventListener('touchend', function (e) {
      if (touchX === null) return;
      var dx = e.changedTouches[0].clientX - touchX;
      touchX = null;
      if (Math.abs(dx) > 50) showLightbox(lbIndex + (dx < 0 ? 1 : -1));
    }, { passive: true });
    document.addEventListener('keydown', function (e) {
      if (!lb.classList.contains('open')) return;
      if (e.key === 'Escape') closeLightbox();
      if (e.key === 'ArrowLeft') showLightbox(lbIndex - 1);
      if (e.key === 'ArrowRight') showLightbox(lbIndex + 1);
    });
    lbDl.innerHTML = IC_DL + '<span></span>';
    lbDl.querySelector('span').textContent = t('photo_download') || 'Download';
    lbShare.innerHTML = IC_SHARE + '<span></span>';
    lbShare.querySelector('span').textContent = t('photo_share') || 'Share';
    document.body.appendChild(lb);
  }
  function showLightbox(i) {
    if (!lbItems.length) return;
    lbIndex = (i + lbItems.length) % lbItems.length;
    var p = lbItems[lbIndex];
    lbImg.src = mediaUrl(p.id);
    lbDl.href = jpgUrl(p.id, true);
    lbDl.setAttribute('download', 'RnB-Dancehall-Lovers-' + p.id + '.jpg');
    lbImg.alt = p.caption || t('site_name') + ' photo';
    lbCap.textContent = [p.caption, p.event_title, (lbIndex + 1) + ' / ' + lbItems.length].filter(Boolean).join(' · ');
    // Load the next photo early so swiping feels instant.
    var next = lbItems[(lbIndex + 1) % lbItems.length];
    if (next) { var pre = new Image(); pre.src = mediaUrl(next.id); }
  }
  function openLightbox(items, i) {
    ensureLightbox();
    lbItems = items;
    showLightbox(i);
    lb.classList.add('open');
    document.body.style.overflow = 'hidden';
    lb.querySelector('.lb-close').focus();
  }
  function closeLightbox() {
    lb.classList.remove('open');
    document.body.style.overflow = '';
  }

  // Photo grid used by the gallery and event pages.
  function galleryItem(items, i) {
    var p = items[i];
    return el('button', { class: 'gallery-item', type: 'button', 'aria-label': 'Open photo' + (p.caption ? ': ' + p.caption : ''), onclick: function () { openLightbox(items, i); } }, [
      el('img', { src: mediaUrl(p.id, true), alt: p.caption || '', loading: 'lazy', width: p.width, height: p.height }),
      p.caption ? el('span', { class: 'gcap', text: p.caption }) : null
    ]);
  }

  // ---------- "Get event updates" (visitors share their contact, with consent) ----------
  var UPD_KEY = 'rnb-updates';
  function updState() { try { return JSON.parse(localStorage.getItem(UPD_KEY) || '{}'); } catch (e) { return {}; } }
  function setUpd(v) { try { localStorage.setItem(UPD_KEY, JSON.stringify(v)); } catch (e) { /* private mode */ } }
  var updOpen = false;
  function openUpdates(force) {
    if (updOpen || EDIT) return;
    var st = updState();
    if (!force && (st.done || (st.later && Date.now() - st.later < 7 * 864e5))) return;
    updOpen = true;
    var msg = el('p', { class: 'upd-msg', role: 'status' });
    var name = el('input', { type: 'text', name: 'name', maxlength: '80', autocomplete: 'name', placeholder: 'Your name', required: true, 'aria-label': 'Your name' });
    var phone = el('input', { type: 'tel', name: 'phone', autocomplete: 'tel', placeholder: 'WhatsApp number, e.g. 0771 234 567', 'aria-label': 'WhatsApp number' });
    var email = el('input', { type: 'email', name: 'email', autocomplete: 'email', placeholder: 'Email (optional)', 'aria-label': 'Email' });
    var trap = el('input', { type: 'text', name: 'website', tabindex: '-1', autocomplete: 'off', class: 'upd-trap', 'aria-hidden': 'true' });
    var consent = el('input', { type: 'checkbox', name: 'consent' });
    var picks = ['events', 'tickets', 'merch'].map(function (k) {
      return el('label', { class: 'upd-chip' }, [el('input', { type: 'checkbox', value: k, checked: true }), el('span', { text: { events: 'New events', tickets: 'Ticket drops', merch: 'Merch' }[k] })]);
    });
    var send = el('button', { type: 'submit', class: 'upd-send', text: 'Keep me posted' });
    function close(later) {
      if (later) setUpd({ later: Date.now() });
      box.classList.remove('show');
      setTimeout(function () { box.remove(); updOpen = false; }, 250);
    }
    var tsBox = el('div', { class: 'ts-box' });
    var form = el('form', { class: 'upd-form', novalidate: true }, [
      name, phone, email, trap,
      el('div', { class: 'upd-chips' }, picks),
      el('label', { class: 'upd-consent' }, [consent, el('span', { text: 'I agree to receive event news and offers from RnB Dancehall Lovers by WhatsApp or email. I can ask to stop at any time.' })]),
      tsBox, msg, send
    ]);
    var check = window.RnbCheck ? window.RnbCheck.attach(tsBox, 'signup') : null;
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      msg.textContent = ''; msg.className = 'upd-msg';
      if (!name.value.trim()) { msg.textContent = 'Please add your name.'; name.focus(); return; }
      if (!phone.value.trim() && !email.value.trim()) { msg.textContent = 'Add a WhatsApp number or an email so we can reach you.'; phone.focus(); return; }
      if (!consent.checked) { msg.textContent = 'Please tick the box to agree to receive updates.'; return; }
      send.disabled = true; send.textContent = 'Saving…';
      (check ? check.token(6000) : Promise.resolve('')).then(function (t) {
        return fetch('/api/contacts', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: name.value, phone: phone.value, email: email.value, website: trap.value, consent: true, page: location.pathname, turnstile: t,
            interests: picks.map(function (p) { var i = p.querySelector('input'); return i.checked ? i.value : null; }).filter(Boolean) })
        });
      }).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Something went wrong.'); return j; }); })
        .then(function () {
          setUpd({ done: Date.now() });
          form.replaceWith(el('div', { class: 'upd-thanks' }, [el('b', { text: 'You’re on the list.' }), el('p', { text: 'We’ll let you know about the next event first.' })]));
          setTimeout(function () { close(false); }, 3500);
        })
        .catch(function (err) { msg.textContent = err.message; msg.className = 'upd-msg err'; send.disabled = false; send.textContent = 'Keep me posted'; if (check) check.reset(); });
    });
    var box = el('aside', { class: 'upd', role: 'dialog', 'aria-label': 'Get event updates' }, [
      el('button', { type: 'button', class: 'upd-x', 'aria-label': 'Not now', text: '×', onclick: function () { close(true); } }),
      el('p', { class: 'upd-kicker', text: 'Don’t miss the next one' }),
      el('h3', { text: 'Get event updates' }),
      el('p', { class: 'upd-sub', text: 'Line-ups, early tickets and merch drops, straight to your WhatsApp.' }),
      form
    ]);
    document.body.appendChild(box);
    requestAnimationFrame(function () { box.classList.add('show'); });
    setTimeout(function () { (force ? name : send).focus({ preventScroll: true }); }, 50);
  }
  // Ask once people have shown interest: after 25 seconds, or after reading most of a page.
  if (!EDIT && !/^\/admin/.test(location.pathname)) {
    setTimeout(function () { openUpdates(false); }, 25000);
    window.addEventListener('scroll', function onScroll() {
      var h = document.documentElement;
      if (h.scrollTop + window.innerHeight > h.scrollHeight * 0.65) { window.removeEventListener('scroll', onScroll); openUpdates(false); }
    }, { passive: true });
  }

  // ---------- Merch card (shop page and home page) ----------
  // A full-bleed photo card: tags on top, then name, details and a price pill
  // over a dark fade. The card itself links into the product's own sheet, where
  // the buy/pay actions live, so list cards don't carry a pay button.
  var MC_ICONS = {
    tag: '<path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.5"/>',
    size: '<path d="M4 7h16v10H4z"/><path d="M8 7v3M12 7v4M16 7v3"/>',
    truck: '<path d="M3 6h11v10H3z"/><path d="M14 9h4l3 3.5V16h-7z"/><circle cx="7" cy="17.5" r="1.8"/><circle cx="17" cy="17.5" r="1.8"/>',
    cal: '<rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
    star: '<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>',
    pin: '<path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'
  };
  function mcIcon(n) { var s = document.createElement('span'); s.className = 'mc-ic'; s.setAttribute('aria-hidden', 'true'); s.innerHTML = '<svg viewBox="0 0 24 24">' + MC_ICONS[n] + '</svg>'; return s; }
  var MC_CATS = { clothing: 'Clothing', headwear: 'Caps & hats', accessories: 'Accessories', drinkware: 'Cups & bottles' };
  function mcMoney(c) { var v = c / 100; return '$' + (v % 1 ? v.toFixed(2) : String(v)); }
  function merchCard(p, o) {
    o = o || {};
    var priced = p.price_cents > 0, sold = p.in_stock === false;
    var href = '/shop?item=' + p.id;
    var isNew = o.newest === p.id;
    // No button on the card: tapping it opens the product's own sheet (link
    // below), which holds the buy/pay actions.
    var link = el('a', { class: 'mcard-link', href: href, 'aria-label': p.name + ', ' + (priced ? mcMoney(p.price_cents) : 'price on request') + (sold ? ', sold out' : '') });
    if (o.onOpen) link.addEventListener('click', function (e) { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); o.onOpen(p); });
    var meta = [];
    if (p.category && MC_CATS[p.category]) meta.push(el('span', null, [mcIcon('tag'), MC_CATS[p.category]]));
    meta.push(el('span', null, [mcIcon('size'), p.sizes.length ? p.sizes.join(' · ') : 'One size']));
    if (o.delivery) meta.push(el('span', null, [mcIcon('truck'), o.delivery]));
    return el('article', { class: 'mcard' + (sold ? ' is-sold' : '') + (p.photo_ids.length ? '' : ' no-photo') }, [
      p.photo_ids.length ? el('div', { class: 'mcard-img', style: "background-image:url('" + mediaUrl(p.photo_ids[0], true) + "')" })
        : el('div', { class: 'mcard-img empty', 'aria-hidden': 'true' }, [el('span', { text: p.name })]),
      el('div', { class: 'mcard-tags' }, [
        sold ? el('span', { class: 'mtag sold', text: 'Sold out' }) : isNew ? el('span', { class: 'mtag new', text: 'New drop' }) : null
      ]),
      el('div', { class: 'mcard-body' }, [
        el('h3', { text: p.name }),
        el('div', { class: 'mcard-meta' }, meta),
        el('div', { class: 'mcard-foot' }, [
          el('span', { class: 'mcard-price' + (priced ? '' : ' soon') }, priced ? [mcMoney(p.price_cents)] : [biEl('clock'), el('span', { class: 'mp-long', text: 'Price\u00a0' }), 'soon'])
        ])
      ]),
      link
    ]);
  }

  // Ticket and event cards in the same style as the merch cards: the photo or
  // flyer fills the card; tickets in a white button, tables and copy-link as
  // small glass buttons; tapping anywhere else opens the event.
  function photoCard(o) {
    var acts = ticketActions(o);
    var primary = acts[0] && acts[0].hasAttribute('data-ticket') && /btn-primary/.test(acts[0].className) ? acts.shift() : null;
    if (primary) { primary.className = 'mcard-btn'; }
    else if (o.link) primary = el('a', { class: 'mcard-btn', href: o.link, text: o.fallbackText || 'See details' });
    acts.forEach(function (b) { b.className = 'mcard-chip' + (/btn-pay/.test(b.className) ? ' btn-pay' : '') + (/btn-copy/.test(b.className) ? ' btn-copy' : ''); });
    var bg = o.bg || el('div', { class: 'mcard-img empty', 'aria-hidden': 'true' }, [el('span', { text: o.title })]);
    if (o.photo) bg = el('div', { class: 'mcard-img', style: "background-image:url('" + mediaUrl(o.photo, true) + "')" });
    var meta = (o.meta || []).filter(function (m) { return m && m[1]; }).map(function (m) { return el('span', null, [mcIcon(m[0]), m[1]]); });
    return el('article', { class: 'mcard ecard' + (o.cls ? ' ' + o.cls : '') }, [
      bg,
      el('div', { class: 'mcard-tags' }, (o.tags || []).filter(Boolean).map(function (tg) { return el('span', { class: 'mtag' + (tg.cls ? ' ' + tg.cls : '') }, [tg.ic ? biEl(tg.ic) : null, tg.text]); })),
      el('div', { class: 'mcard-body' }, [
        el('h3', { text: o.title }),
        meta.length ? el('div', { class: 'mcard-meta' }, meta) : null,
        el('div', { class: 'mcard-foot' }, [o.pill ? el('span', { class: 'mcard-price', text: o.pill }) : null, primary]),
        acts.length ? el('div', { class: 'mcard-chips' }, acts) : null
      ]),
      o.link ? el('a', { class: 'mcard-link', href: o.link, 'aria-label': o.title + ': event details' }) : null
    ]);
  }
  function timeOf(iso) {
    try { return new Intl.DateTimeFormat('en-GB', { hour: 'numeric', minute: '2-digit', timeZone: 'Africa/Harare' }).format(new Date(iso)); } catch (e) { return ''; }
  }

  // ---------- Opening the ticket site ----------
  // Tickets are sold on Megaticket and the other ticket sites. A link to one of
  // them opens in a window on this site so the buyer never has to leave; a link
  // to any other site opens as usual. Paying on this site's own checkout is the
  // "Pay" button (the paywall further down).
  var TK_KEY = 'rnb-ticket-buyer';
  var TICKET_HOSTS = /megaticket|quicket|computicket|webtickets|tixafrica|eventbrite|howler|sahwigate|ticketpro|ticketbox/i;
  function isTicketLink(a) {
    if (!a || !a.href || a.hasAttribute('data-no-gate')) return false;
    if (a.hasAttribute('data-ticket')) return true;
    try { var u = new URL(a.href, location.href); return u.host !== location.host && TICKET_HOSTS.test(u.host); } catch (e) { return false; }
  }
  function phoneOk(v) {
    var p = String(v || '').replace(/[\s()-]/g, '');
    if (/^\+?263/.test(p)) p = '0' + p.replace(/^\+?263/, '');
    return /^07\d{8}$/.test(p) || /^\+\d{8,15}$/.test(p);
  }
  var sitePhone = '+263 771 674 200';

  // A ticket link goes straight to the ticket window (no details form first).

  // ---------- Ticket window ----------
  // The ticket site (Megaticket and the other known ticket sites) opens in a
  // window on this site: people pick their tickets and pay there (EcoCash,
  // InnBucks, card…) without leaving. The server first checks that the ticket
  // site allows being shown inside another site; when it doesn't, the window
  // offers a button that opens it in a new tab instead.
  function isTicketSite(href) {
    try { var u = new URL(href, location.href); return u.protocol === 'https:' && u.host !== location.host && TICKET_HOSTS.test(u.host); } catch (e) { return false; }
  }
  var LOCK = '<svg viewBox="0 0 24 24"><rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/></svg>';
  var twOpen = false;
  function openTicketWindow(href) {
    if (twOpen) return;
    twOpen = true;
    var u = new URL(href, location.href);
    var host = u.host.replace(/^www\./, '');
    var label = /megaticket/i.test(host) ? 'Megaticket' : /sahwigate/i.test(host) ? 'Sahwigate' : host;
    var loads = 0;
    var lock = el('span', { class: 'tw-lock', 'aria-hidden': 'true' });
    lock.innerHTML = LOCK;
    var newTab = el('a', { class: 'tw-open', href: u.href, target: '_blank', rel: 'noopener', 'data-no-gate': '', text: 'New tab ↗', title: 'Open ' + label + ' in a new tab' });
    var body = el('div', { class: 'tw-body' }, [
      el('div', { class: 'tw-load', role: 'status' }, [el('span', { class: 'tw-spin', 'aria-hidden': 'true' }), 'Opening ' + label + '…'])
    ]);
    var box = el('div', { class: 'tw-box', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Tickets on ' + label }, [
      el('div', { class: 'tw-bar' }, [
        lock,
        el('div', { class: 'tw-title' }, [el('b', { text: 'Tickets · ' + label }), el('small', { text: 'Secure checkout on ' + host })]),
        newTab,
        el('button', { type: 'button', class: 'tw-x', 'aria-label': 'Close tickets', text: '×', onclick: function () { close(true); } })
      ]),
      body,
      el('p', { class: 'tw-foot' }, ['You’re buying on ' + label + ', the official ticket seller. Payment page not showing? ',
        el('a', { href: u.href, target: '_blank', rel: 'noopener', 'data-no-gate': '', text: 'Open it in a new tab' }), '.'])
    ]);
    var bg = el('div', { class: 'tw-bg' });
    var wrapEl = el('div', { class: 'tw-wrap' }, [bg, box]);
    function onKey(e) { if (e.key === 'Escape') close(true); }
    function onPop() { close(false); }
    function close(fromButton) {
      if (!twOpen) return;
      twOpen = false;
      window.removeEventListener('popstate', onPop);
      document.removeEventListener('keydown', onKey);
      // Take back the history step added on opening, unless the ticket site
      // has moved on to other pages (then "back" would move inside it).
      if (fromButton && loads <= 1 && history.state && history.state.rnbTickets) history.back();
      wrapEl.classList.remove('show');
      document.body.style.overflow = '';
      setTimeout(function () { wrapEl.remove(); }, 220);
    }
    bg.addEventListener('click', function () { close(true); });
    document.addEventListener('keydown', onKey);
    // The phone's back button closes the window instead of leaving the site.
    try { history.pushState({ rnbTickets: true }, ''); window.addEventListener('popstate', onPop); } catch (e) { /* old browser */ }
    document.body.appendChild(wrapEl);
    document.body.style.overflow = 'hidden';
    requestAnimationFrame(function () { wrapEl.classList.add('show'); });

    function fallback() {
      body.textContent = '';
      body.appendChild(el('div', { class: 'tw-fall' }, [
        el('b', { text: label + ' opens in a new tab' }),
        el('p', { text: 'This ticket site can’t be shown inside our website. Tap below to choose your tickets and pay there.' }),
        el('a', { class: 'btn btn-primary', href: u.href, target: '_blank', rel: 'noopener', 'data-no-gate': '', text: 'Continue to ' + label + ' →', onclick: function () { setTimeout(function () { close(true); }, 150); } })
      ]));
    }
    api('/api/ticket-frame?url=' + encodeURIComponent(u.href)).then(function (r) {
      if (!twOpen) return;
      if (!r || !r.frame) return fallback();
      var frame = el('iframe', { class: 'tw-frame', src: u.href, title: 'Tickets on ' + label, allow: 'clipboard-write', referrerpolicy: 'strict-origin-when-cross-origin' });
      frame.addEventListener('load', function () { loads += 1; body.classList.add('ready'); });
      body.appendChild(frame);
    }).catch(fallback);
  }

  // ---------- Ticket button ----------
  // One button everywhere: it opens the ticket page (openTicketTiers). A card
  // with no event behind it keeps its outside link.
  function ticketActions(o, cls) {
    var ticket = safeLink(o.url), text = o.ticketText || t('ticket_btn') || 'Get Tickets';
    if (!o.eventId) return ticket ? [el('a', { class: 'btn btn-primary ' + (cls || ''), href: ticket, target: '_blank', rel: 'noopener', 'data-ticket': '', text: text })] : [];
    if (!ticket && !o.onsite && !(o.tiers && o.tiers.length)) return [];
    var b = el('button', { type: 'button', class: 'btn btn-primary ' + (cls || ''), 'data-ticket': '', text: text, 'aria-label': 'Get tickets to ' + (o.title || t('site_name')) });
    b.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); openTicketTiers(o); });
    return [b];
  }

  // ---------- "Pay": our own ticket checkout ----------
  // Tapping "Pay" keeps the buyer on this website instead of sending them to
  // the ticket site: an order summary, how they want to pay (EcoCash, O'mari,
  // InnBucks, OneMoney, ZimSwitch or Visa / Mastercard) and their details, then
  // a Thank-you slip in the same style as the app's. Ticket money is collected
  // by our ticket partner, so the last step confirms on WhatsApp - it never
  // says a payment went through by itself.
  var pwOpen = false, payCfg = null;
  // Real brand artwork, the same files the app ships (public/pay/*). OneMoney
  // has no official artwork, so it shows as letters.
  var PAY_LOGOS = { ecocash: ['/pay/ecocash.svg'], innbucks: ['/pay/innbucks.svg'], omari: ['/pay/omari.webp'], zimswitch: ['/pay/zimswitch.svg'], card: ['/pay/visa.svg', '/pay/mastercard.webp'], onemoney: [] };
  var PAY_METHODS = [
    { id: 'card', name: 'Visa / Mastercard', kind: 'card', hint: 'You type your card on the secure payment page' }
  ];
  function payIcon(id) {
    var b = el('span', { class: 'ckx-badge', 'aria-hidden': 'true' });
    var files = PAY_LOGOS[id] || [];
    if (files.length) files.forEach(function (f) { b.appendChild(el('img', { src: f, alt: '', loading: 'lazy', decoding: 'async' })); });
    else b.appendChild(el('span', { class: 'bx', text: id === 'onemoney' ? '1M' : id.slice(0, 2).toUpperCase() }));
    return b;
  }
  function waLink(phone, text) {
    return 'https://wa.me/' + String(phone || sitePhone).replace(/\D/g, '').replace(/^0/, '263') + '?text=' + encodeURIComponent(text);
  }
  // QR + barcode for issued tickets, from the vendored libs, loaded once,
  // only when a buyer actually gets codes.
  var tkLibs = null;
  function ticketLibs() {
    if (tkLibs) return tkLibs;
    function one(src) {
      return new Promise(function (resolve) {
        var s = document.createElement('script');
        s.src = src; s.onload = resolve; s.onerror = resolve;
        document.head.appendChild(s);
      });
    }
    tkLibs = Promise.all([one('/js/qrcode.js'), one('/js/vendor/JsBarcode.all.min.js')]);
    return tkLibs;
  }
  // The QR on a ticket opens its public check page (/ticket/CODE) so anyone
  // scanning it sees the status; the barcode stays the raw code for door
  // scanners that type it into the check box.
  function ticketCheckUrl(code) { return location.origin + '/ticket/' + encodeURIComponent(code); }
  function qrImg(code) {
    try {
      if (!window.qrcode) return null;
      var q = window.qrcode(0, 'M');
      q.addData(code); q.make();
      var img = el('img', { class: 'tk-qr', alt: 'QR code for ticket ' + code });
      img.src = q.createDataURL(5, 2);
      return img;
    } catch (e) { return null; }
  }
  function barcodeSvg(code) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'tk-barcode');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Barcode for ticket ' + code);
    try { if (window.JsBarcode) window.JsBarcode(svg, code, { format: 'CODE128', displayValue: false, margin: 0, height: 48, width: 1.8 }); } catch (e) { /* no barcode */ }
    return svg;
  }

  // ---------- Tickets sold on this site ----------
  // When the admin puts a price on an event (Admin → Tickets), "Buy tickets"
  // sells real codes from the printed batches: the buyer picks how many and
  // how to pay (Paynow or cash at the door), and each code comes back as a QR
  // code and a barcode for the door.
  function tkSheet(onClose) {
    var timers = [];
    var bg = el('div', { class: 'tk-bg' });
    var box = el('div', { class: 'tk-box tk-box-wide', role: 'dialog', 'aria-modal': 'true' });
    var wrapEl = el('div', { class: 'tk-wrap' }, [bg, box]);
    function onKey(e) { if (e.key === 'Escape') close(); }
    function close() {
      timers.forEach(clearTimeout);
      wrapEl.classList.remove('show');
      document.body.style.overflow = '';
      document.removeEventListener('keydown', onKey);
      if (onClose) onClose();
      setTimeout(function () { wrapEl.remove(); pwOpen = false; }, 220);
    }
    return {
      wrap: wrapEl, box: box, close: close,
      x: function () { return el('button', { type: 'button', class: 'upd-x', 'aria-label': 'Close', text: '×', onclick: close }); },
      later: function (fn, ms) { var id = setTimeout(fn, ms); timers.push(id); return id; },
      open: function () {
        document.addEventListener('keydown', onKey);
        bg.addEventListener('click', close);
        document.body.appendChild(wrapEl);
        document.body.style.overflow = 'hidden';
        requestAnimationFrame(function () { wrapEl.classList.add('show'); });
      }
    };
  }
  function tkDollars(cents) { var v = (Number(cents) || 0) / 100; return '$' + (v % 1 ? v.toFixed(2) : String(v)); }
  var TK_TICKET_WORDS = { available: 'Valid', reserved: 'Held', sold: 'Paid', used: 'Checked in', void: 'Void' };

  // "Get Tickets" opens the one ticket page used everywhere on the site: photos,
  // what the night is, the packages set in the CRM (each with its own price) and
  // one Checkout button. Vendors have their own packages on the same page.
  function tierCardsOf(list) {
    return (list || []).filter(function (x) { return x && x.name; }).map(function (t) {
      return { name: t.name, note: t.note || '', pack: t.qty || 1, priceCents: t.price_cents, soldOut: !!t.sold_out, tierId: t.id, phase: t.phase || 0, closed: t.open === false };
    });
  }
  function tierSlug(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); }
  function noEmoji(s) {
    return String(s || '').replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u200d\ufe0f\u{1F1E6}-\u{1F1FF}]/gu, '').split('\n').map(function (l) { return l.trim(); }).join('\n').trim();
  }
  // The photos the home page shows, used when an event has too few of its own.
  var HOME_PHOTOS = ['/img/p1.jpg', '/img/p4.jpg', '/img/p8.jpg', '/img/p11.jpg'];
  var PK_IC = {
    chat: '<path d="M4 5h16v11H9l-5 4z"/>',
    pin: '<path d="M12 21s7-6.2 7-11.500A7 7 0 0 0 5 9.500C5 14.800 12 21 12 21z"/><circle cx="12" cy="9.500" r="2.500"/>',
    cal: '<rect x="4" y="5" width="16" height="15" rx="3"/><path d="M4 10h16M8 3v4M16 3v4"/>',
    clock: '<circle cx="12" cy="12" r="8.500"/><path d="M12 7.500V12l3 2"/>',
    qr: '<path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2M20 14v6h-6"/>',
    ticket: '<path d="M4 7h16v3.500a1.500 1.500 0 0 0 0 3V17H4v-3.500a1.500 1.500 0 0 0 0-3zM14 7v10"/>',
    check: '<circle cx="12" cy="12" r="8.500"/><path d="m8.500 12.200 2.400 2.400 4.600-4.800"/>',
    truck: '<path d="M3 7h11v9H3zM14 10h4l3 3v3h-7"/><circle cx="7" cy="17.500" r="1.800"/><circle cx="17" cy="17.500" r="1.800"/>',
    back: '<path d="M20 11a8 8 0 1 0-2.300 5.700M20 5v6h-6"/>',
    left: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
    lock: '<rect x="5" y="11" width="14" height="9" rx="2.500"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'
  };
  function pkIcon(n) {
    var s = el('span', { class: 'pk-ic', 'aria-hidden': 'true' });
    s.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + PK_IC[n] + '</svg>';
    return s;
  }

  // ---------- The one checkout ----------
  // Tickets, vendor packages and merch all use the page below: step 1 shows what
  // is for sale, step 2 takes the buyer's details and the card, step 3 confirms.
  // Change it here and it changes everywhere.
  function pkPage(onClose) {
    if (pwOpen) return null;
    pwOpen = true;
    var clock = null, ro = null;
    var sh = tkSheet(function () { clearInterval(clock); if (ro) ro.disconnect(); window.removeEventListener('resize', place); document.body.classList.remove('tk-page'); if (onClose) onClose(); });
    // A full page under the site header, so the header and its menu stay put.
    sh.wrap.classList.add('tk-full');
    sh.box.classList.add('tk-box-page');
    document.body.classList.add('tk-page');
    var hd = document.querySelector('header[data-site]');
    function place() { if (hd) sh.wrap.style.top = Math.max(0, Math.round(hd.getBoundingClientRect().bottom)) + 'px'; }
    place();
    window.addEventListener('resize', place);
    // The countdown bar loads a moment later and pushes the header down.
    [300, 1200, 3000].forEach(function (ms) { sh.later(place, ms); });
    if (hd && window.ResizeObserver) { ro = new ResizeObserver(place); ro.observe(hd); }
    var held = el('span', { class: 'pk-held', hidden: true });
    var back = el('button', { type: 'button', class: 'tk-back', onclick: function () { if (sh.back) sh.back(); else sh.close(); } }, [pkIcon('left'), el('span', { text: 'Back' })]);
    sh.box.appendChild(el('div', { class: 'tk-pagebar' }, [held, back]));
    sh.page = el('div', { class: 'pk', 'aria-live': 'polite' });
    sh.box.appendChild(sh.page);
    sh.back = null;
    sh.view = function (cls) { sh.hold(0); sh.page.textContent = ''; sh.page.className = cls || 'pk'; sh.box.scrollTop = 0; return sh.page; };
    // Counts down while the details are being filled in; at zero the first step is shown again with fresh prices.
    sh.hold = function (secs, over) {
      clearInterval(clock); held.hidden = !secs;
      if (!secs) return;
      var end = Date.now() + secs * 1000;
      function tick() {
        var s = Math.max(0, Math.round((end - Date.now()) / 1000));
        held.textContent = 'Held for you ' + String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
        if (!s) { clearInterval(clock); over(); }
      }
      clock = setInterval(tick, 1000); tick();
    };
    sh.open();
    return sh;
  }
  function pkGallery(shots, label, src) {
    var big = el('div', { class: 'pk-big', role: 'img', 'aria-label': label }), side = el('div', { class: 'pk-side' });
    function show(i) {
      if (shots[i]) big.style.backgroundImage = "url('" + src(shots[i], false) + "')";
      [].forEach.call(side.children, function (b, j) { b.classList.toggle('on', j === i); });
    }
    if (shots.length > 1) shots.forEach(function (id, i) {
      side.appendChild(el('button', { type: 'button', 'aria-label': 'Photo ' + (i + 1), style: "background-image:url('" + src(id, true) + "')", onclick: function () { show(i); } }));
    });
    show(0);
    return el('div', { class: 'pk-media' }, [el('div', { class: 'pk-gal' + (shots.length > 1 ? '' : ' one') }, shots.length > 1 ? [big, side] : [big])]);
  }
  function pkAbout(text) {
    var b = el('button', { type: 'button', class: 'pk-about', 'aria-expanded': 'false', text: text });
    b.addEventListener('click', function () { var on = b.classList.toggle('open'); b.setAttribute('aria-expanded', String(on)); });
    return b;
  }
  function pkFacts(list) {
    return el('div', { class: 'pk-facts' }, list.map(function (f) { return el('div', null, [pkIcon(f[0]), el('span', { text: f[1] })]); }));
  }
  function pkQty(get, set) {
    var n = el('b', { 'aria-live': 'polite', text: String(get()) });
    function b(d, label, sign) { return el('button', { type: 'button', 'aria-label': label, text: sign, onclick: function () { set(get() + d); n.textContent = String(get()); } }); }
    return el('div', { class: 'pk-qty' }, [el('span', { text: 'How many' }), el('div', null, [b(-1, 'One less', '−'), n, b(1, 'One more', '+')])]);
  }
  function pkGo(onclick, type) {
    var label = el('span'), b = el('button', { type: type || 'button', class: 'pk-go', onclick: onclick || null }, [pkIcon('lock'), label]);
    b.say = function (t) { label.textContent = t; };
    return b;
  }
  // How cards are taken right now: 'card' (payment company connected), 'test'
  // (not connected, but this is staff: the practice card) or 'none'.
  function payMode() { return fetch('/api/pay/mode', { credentials: 'same-origin', cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (d) { return d.mode; }).catch(function () { return 'none'; }); }
  function payNote(mode, wait) {
    return wait ? 'This item has no price yet. You can buy it as soon as the price is set.'
      : mode === 'none' ? 'Card payments are opening soon. You will be able to pay here with Visa or Mastercard.'
      : 'Pay with Visa or Mastercard from any country. Your confirmation opens as soon as you have paid.';
  }
  function pkNote(text) { return el('p', { class: 'pk-note' }, [payIcon('card'), el('span', { text: text })]); }

  // Step 2, the same for everything. c = { slip, cents, total, action, business, delivery, wait, saved, place, done, back }
  function pkDetails(sh, c) {
    var page = sh.view('pk pk-form');
    sh.back = c.back;
    var msg = el('p', { class: 'upd-msg', role: 'status' }), saved = c.saved || {};
    function input(name, type, holder, auto, max, mode) { return el('input', { class: 'ckx-input', type: type, name: name, placeholder: holder, autocomplete: auto, maxlength: String(max), inputmode: mode || null, value: saved[name] || '' }); }
    var f = {
      business: input('business', 'text', 'e.g. Mama’s Kitchen', 'organization', 80), name: input('name', 'text', 'e.g. Tariro Moyo', 'name', 80),
      phone: input('phone', 'tel', '0771 234 567', 'tel', 30), email: input('email', 'email', 'you@example.com', 'email', 200),
      city: input('city', 'text', 'Harare', 'address-level2', 100), address: input('address', 'text', 'House number, street, suburb', 'street-address', 500),
      note: input('note', 'text', 'e.g. call before delivering', 'off', 500)
    };
    var card = { no: input('cc', 'text', '4242 4242 4242 4242', 'off', 23, 'numeric'), exp: input('exp', 'text', '12/30', 'off', 5, 'numeric'), cvc: input('cvc', 'text', '123', 'off', 4, 'numeric') };
    var trap = el('input', { type: 'text', name: 'website', tabindex: '-1', autocomplete: 'off', class: 'upd-trap', 'aria-hidden': 'true' });
    var tsBox = el('div', { class: 'ts-box' });
    var check = window.RnbCheck ? window.RnbCheck.attach(tsBox, c.action) : null;
    var go = pkGo(null, 'submit'), credit = el('button', { type: 'button', class: 'btn btn-outline btn-block ckx-credit', hidden: true });
    function label() { go.say(c.wait ? 'Price on request' : 'Checkout · ' + c.total); }
    label();
    function field(text, node) { return el('label', { class: 'ckx-field' }, [el('span', { text: text }), node]); }
    var mode = 'none', note = el('div'), cardBox = el('div');
    var form = el('form', { class: 'pk-details', novalidate: true, autocomplete: 'on' }, [
      el('h2', { class: 'pk-title', text: 'Checkout' }),
      el('div', { class: 'ckx-fields' }, [c.business ? field('Business name', f.business) : null, field('Your name', f.name), field('WhatsApp number', f.phone), field('Email (optional)', f.email)]),
      c.delivery ? el('h3', { class: 'pk-sub', text: 'Delivery' }) : null,
      c.delivery ? el('div', { class: 'ckx-fields' }, [field('City or town', f.city), field('Delivery address', f.address), field('Note (optional)', f.note)]) : null,
      cardBox, trap, tsBox, note, msg, credit, go
    ]);
    page.appendChild(receipt(c.slip));
    page.appendChild(form);
    // The card is always asked for. The boxes stay locked, and Checkout stays off, until cards can really be taken.
    cardBox.appendChild(el('h3', { class: 'pk-sub' }, [el('span', { text: 'Card details' }), payIcon('card')]));
    cardBox.appendChild(el('div', { class: 'ckx-fields' }, [field('Card number', card.no), el('div', { class: 'pk-two' }, [field('Expiry', card.exp), field('CVC', card.cvc)])]));
    function lock(on) { [card.no, card.exp, card.cvc].forEach(function (i) { i.disabled = on; }); }
    lock(true);
    note.appendChild(el('p', { class: 'pk-text pk-soon', text: payNote('none', c.wait) }));
    if (!c.wait) payMode().then(function (m) {
      mode = m; note.textContent = '';
      if (m === 'test') {
        lock(false);
        note.appendChild(el('p', { class: 'pk-note' }, [el('span', { text: 'Practice mode. Only you see this, because you are logged in to the CRM. Use card 4242 4242 4242 4242, any future date and any CVC. No money moves and the ticket is marked as a test.' })]));
      } else { cardBox.hidden = m === 'card'; note.appendChild(pkNote(payNote(m))); } // Paynow asks for the card on its own page
      if (m !== 'none') sh.hold(900, c.back);
      refresh();
    });
    card.no.addEventListener('input', function () { card.no.value = card.no.value.replace(/\D/g, '').slice(0, 19).replace(/(.{4})(?=.)/g, '$1 '); });
    card.exp.addEventListener('input', function () { var v = card.exp.value.replace(/\D/g, '').slice(0, 4); card.exp.value = v.length > 2 ? v.slice(0, 2) + '/' + v.slice(2) : v; });
    card.cvc.addEventListener('input', function () { card.cvc.value = card.cvc.value.replace(/\D/g, ''); });

    function refresh() {
      var ready = f.name.value.trim() && phoneOk(f.phone.value) && (!c.business || f.business.value.trim()) && (!c.delivery || f.city.value.trim() && f.address.value.trim());
      credit.disabled = !ready;
      go.disabled = !ready || c.wait || mode === 'none' || mode === 'test' && !(card.no.value && card.exp.value && card.cvc.value);
    }
    form.addEventListener('input', refresh);
    refresh();
    fillFromVisitor().then(function (v) {
      if (v) ['name', 'phone', 'email'].forEach(function (k) { if (v[k] && !f[k].value) f[k].value = v[k]; });
      refresh();
    });
    if (!c.wait) myCredit().then(function (cents) {
      if (!(c.cents > 0) || cents < c.cents) return;
      credit.textContent = 'Checkout with my credit (' + tkDollars(cents) + ')';
      credit.hidden = false;
    });
    function cardWrong() {
      var no = card.no.value.replace(/\D/g, ''), m = /^(\d\d)\/(\d\d)$/.exec(card.exp.value), now = new Date();
      if (no !== '4242424242424242') return [card.no, 'Practice mode only takes the practice card 4242 4242 4242 4242. Please do not type a real card here.'];
      if (!m || +m[1] < 1 || +m[1] > 12 || (2000 + +m[2]) * 12 + +m[1] < now.getFullYear() * 12 + now.getMonth() + 1) return [card.exp, 'Check the expiry date, for example 12/30.'];
      if (card.cvc.value.length < 3) return [card.cvc, 'Type the 3 numbers on the back of the card.'];
      return null;
    }
    function run(method) {
      msg.textContent = '';
      var d = { website: trap.value, method: method };
      Object.keys(f).forEach(function (k) { d[k] = f[k].value.trim(); });
      if (d.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email)) { msg.textContent = 'Please check your email address, or leave it empty.'; f.email.focus(); return; }
      try { localStorage.setItem(TK_KEY, JSON.stringify({ name: d.name, phone: d.phone, at: Date.now() })); } catch (err) { /* private mode */ }
      credit.disabled = go.disabled = true; go.say('One moment…');
      (check ? check.token(8000) : Promise.resolve('')).then(function (tk) {
        d.turnstile = tk;
        return fetch(c.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(c.body(d)) });
      }).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Something went wrong.'); return j; }); })
        .then(function (ord) { if (check) check.reset(); sh.hold(0); if (!goPay(ord)) c.done(ord); })
        .catch(function (err) { msg.textContent = err.message; if (check) check.reset(); label(); refresh(); });
    }
    credit.addEventListener('click', function () { run('credit'); });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (go.disabled) return;
      var bad = mode === 'test' && !c.wait ? cardWrong() : null;
      if (bad) { msg.textContent = bad[1]; bad[0].focus(); return; }
      run(mode === 'test' && !c.wait ? 'test' : 'card');
    });
    setTimeout(function () { (c.business ? f.business : f.name).focus({ preventScroll: true }); }, 40);
  }

  // Step 3 while the money has not arrived: what was ordered, the reference, and it updates by itself.
  function pkWaiting(sh, w) {
    var page = sh.view('pk-done'), mark = el('span');
    page.appendChild(el('span', { class: 'pk-tickmark' }, [pkIcon('check')]));
    page.appendChild(el('h2', { class: 'pk-title', text: w.title }));
    page.appendChild(el('p', { class: 'pk-text', text: w.text }));
    page.appendChild(receipt(w.slip));
    if (w.pay) page.appendChild(w.pay);
    page.appendChild(mark);
    page.appendChild(el('button', { type: 'button', class: 'btn btn-outline btn-block', text: 'Done', onclick: sh.close }));
    sh.back = null;
    var tries = 0;
    function tick() {
      if (!mark.isConnected || ++tries > 240) return;
      api(w.poll).then(function (n) { if (!mark.isConnected) return; if (w.changed(n)) w.update(n); else sh.later(tick, w.every || 15000); }, function () { sh.later(tick, 30000); });
    }
    sh.later(tick, w.every || 15000);
  }

  // Merch: one item on the same page as the tickets. c = { product, photo(id, small), priceText, size, saved, more, bag(size, qty), checkout(size, qty) }
  function openItem(sh, c) {
    var p = c.product, sold = p.in_stock === false, priced = p.price_cents > 0, size = p.sizes[0] || '', qty = 1;
    var page = sh.view('pk'); sh.back = null;
    page.appendChild(pkGallery(p.photo_ids.slice(0, 4), p.name, c.photo));
    var info = el('div', { class: 'pk-info' }, [el('h2', { class: 'pk-title', text: p.name })]);
    if (p.description) info.appendChild(pkAbout(p.description));
    info.appendChild(pkFacts([['check', 'Official merch'], ['truck', 'Delivered in 14 days'], ['back', '7-day returns'], ['lock', 'Safe card payment']]));
    info.appendChild(el('div', { class: 'pk-price', text: sold ? 'Sold out' : priced ? tkDollars(p.price_cents) : 'Price on request' }));
    var go = pkGo(function () { c.checkout(size, qty); });
    function paint() { go.disabled = sold; go.say(sold ? 'Sold out' : 'Checkout · ' + tkDollars(p.price_cents * qty)); }
    var rows = el('div', { class: 'pk-rows', role: 'radiogroup', 'aria-label': 'Size' });
    (p.sizes.length ? p.sizes : ['One size']).forEach(function (z) {
      rows.appendChild(el('button', { type: 'button', role: 'radio', class: 'pk-row', disabled: sold, 'aria-checked': String(!p.sizes.length || z === size), onclick: function () {
        if (p.sizes.length) size = z;
        [].forEach.call(rows.children, function (b, i) { b.setAttribute('aria-checked', String(!p.sizes.length || p.sizes[i] === size)); });
      } }, [el('span', null, [el('b', { text: p.sizes.length ? 'Size ' + z : z })]), el('b', { text: priced ? tkDollars(p.price_cents) : '' })]));
    });
    info.appendChild(el('div', { class: 'pk-label', text: p.sizes.length ? 'Choose your size' : 'Size' }));
    info.appendChild(rows);
    if (!sold && priced) info.appendChild(pkQty(function () { return qty; }, function (n) { qty = Math.max(1, Math.min(20, n)); paint(); }));
    if (!sold && priced) info.appendChild(pkNote('Pay with Visa or Mastercard from any country.'));
    if (!sold && priced) info.appendChild(el('button', { type: 'button', class: 'pk-more', text: 'Add to bag and keep shopping', onclick: function () { c.bag(size, qty); } }));
    // No price yet: people ask on WhatsApp. With a price: Checkout.
    info.appendChild(el('div', { class: 'pk-bar' }, [priced || sold ? go : el('a', { class: 'pk-go', href: c.ask(size), target: '_blank', rel: 'noopener', onclick: function () { this.href = c.ask(size); } }, [pkIcon('chat'), el('span', { text: 'Ask on WhatsApp' })])]));
    paint();
    page.appendChild(info);
    if (c.more) page.appendChild(c.more);
  }

  function openTicketTiers(o) {
    if (!o) return;
    var sh = pkPage();
    if (!sh) return;
    var page = sh.view('pk');
    page.appendChild(el('p', { class: 'status-msg', text: 'Loading tickets…' }));
    var info = {}, ev = {}, shots = [], who = o.vendors ? 'vendor' : 'guest', qty = 1, pick = { guest: null, vendor: null };
    var packs = { guest: [], vendor: [] };
    function when() { return ev.starts_at ? fmtLong(ev.starts_at) : (o.dateLine || o.when || ''); }
    function shown() { return packs[who].filter(function (p) { return !p.closed; }); } // the phase on sale today, chosen by the date
    function open(p) { return p && !p.soldOut && !p.closed; }
    function choose() { var L = shown(), c = pick[who]; if (!c || L.indexOf(c) < 0 || !open(c)) pick[who] = L.filter(open)[0] || null; }
    function total(c) { return tkDollars(c.priceCents * qty); }

    Promise.all([
      o.eventId ? api('/api/tickets/event/' + o.eventId).catch(function () { return {}; }) : {},
      o.eventId ? api('/api/events/' + o.eventId).catch(function () { return {}; }) : {}
    ]).then(function (r) {
      info = r[0] || {}; ev = (r[1] && r[1].event) || {};
      packs.guest = tierCardsOf(info.tiers); packs.vendor = tierCardsOf(info.vendor_tiers);
      if (who === 'vendor' && !packs.vendor.length) who = 'guest';
      // A shared link can name the package: /events/6?tickets=1#vip
      packs[who].forEach(function (c) { if (location.hash && '#' + tierSlug(c.name) === location.hash && open(c)) pick[who] = c; });
      shots = [ev.cover_media_id, ev.tickets_flyer_id].filter(Boolean)
        .concat(((r[1] && r[1].photos) || []).map(function (p) { return p.id; }), HOME_PHOTOS)
        .filter(function (x, i, a) { return a.indexOf(x) === i; }).slice(0, 4);
      draw();
    });

    function draw() {
      page = sh.view('pk'); sh.back = null;
      page.appendChild(pkGallery(shots, (ev.title || o.title || 'Event') + ' photo', mediaUrl));
      var box = el('div', { class: 'pk-info' }), about = noEmoji(ev.description);
      page.appendChild(box);
      box.appendChild(el('h2', { class: 'pk-title', text: ev.title || o.title || 'Tickets' }));
      if (about) box.appendChild(pkAbout(about));
      box.appendChild(pkFacts([['pin', ev.venue || o.venue || 'Venue soon'], ['cal', ev.starts_at ? fmt(ev.starts_at, { weekday: 'short', day: 'numeric', month: 'short' }) : (o.when || 'Date soon')],
        ['clock', ev.starts_at ? timeOf(ev.starts_at) : 'Time soon'], ['qr', 'QR code entry']]));
      var pickBox = el('div'); box.appendChild(pickBox); packages(pickBox);
    }
    function tabs(list, on, label, tap) {
      return el('div', { class: 'pk-who', role: 'radiogroup', 'aria-label': label, style: 'grid-template-columns:repeat(' + list.length + ',1fr)' }, list.map(function (w) {
        return el('button', { type: 'button', role: 'radio', 'aria-checked': String(on === w[0]), text: w[1], onclick: function () { tap(w[0]); } });
      }));
    }
    function packages(box) {
      box.textContent = '';
      choose();
      if (packs.vendor.length) box.appendChild(tabs([['guest', 'Tickets'], ['vendor', 'Vendors']], who, 'Who are you buying for', function (w) { who = w; qty = 1; packages(box); }));
      // Sold by a ticket company instead of here: their page opens inside the site.
      if (!packs[who].length && safeLink(ev.ticket_url)) { box.appendChild(el('div', { class: 'pk-bar' }, [el('a', { class: 'pk-go', href: safeLink(ev.ticket_url), text: 'Checkout' })])); return; }
      if (!packs[who].length) { box.appendChild(el('p', { class: 'pk-text', text: 'Tickets for this event are not on sale yet.' })); return; }
      var price = el('div', { class: 'pk-price' }), go = pkGo(function () { details(pick[who]); });
      box.appendChild(price);
      box.appendChild(el('div', { class: 'pk-label', text: who === 'vendor' ? 'Vendor packages' : 'Ticket packages' }));
      var rows = el('div', { class: 'pk-rows', role: 'radiogroup', 'aria-label': 'Packages' }), L = shown();
      function paint() {
        var c = pick[who];
        price.textContent = c ? tkDollars(c.priceCents) : '';
        price.hidden = !c;
        go.disabled = !c;
        go.say(c ? 'Checkout · ' + total(c) : 'Sold out');
        [].forEach.call(rows.children, function (b, i) { b.setAttribute('aria-checked', String(L[i] === c)); });
      }
      L.forEach(function (p) {
        rows.appendChild(el('button', { type: 'button', role: 'radio', class: 'pk-row', disabled: !open(p), onclick: function () { pick[who] = p; paint(); } }, [
          el('span', null, [el('b', { text: p.name }), el('small', { text: p.soldOut ? 'Sold out' : [p.pack > 1 ? p.pack + ' tickets' : '', p.note].filter(Boolean).join(' · ') || '1 ticket' })]),
          el('b', { text: tkDollars(p.priceCents) })
        ]));
      });
      box.appendChild(rows);
      box.appendChild(pkQty(function () { return qty; }, function (n) { qty = Math.min(info.max_per_order || 10, Math.max(1, n)); paint(); }));
      box.appendChild(pkNote('Pay with Visa or Mastercard from any country. Your QR ticket opens as soon as you have paid.'));
      box.appendChild(el('div', { class: 'pk-bar' }, [go]));
      paint();
    }
    function details(c) {
      if (EDIT) return; // only looking, inside the CRM's Website details
      var vendor = who === 'vendor';
      pkDetails(sh, {
        url: '/api/ticket-orders', action: 'tickets', business: vendor, cents: c.priceCents * qty, total: total(c), back: draw,
        slip: { photo: shots[0] ? mediaUrl(shots[0], true) : '', title: ev.title || o.title || 'Your ticket', sub: [when(), ev.venue || o.venue].filter(Boolean).join(' · '),
          idLabel: vendor ? 'Vendor package' : 'Ticket', id: c.name + (qty > 1 ? ' × ' + qty : ''), amountText: total(c), code: 'RNB' },
        body: function (d) { return Object.assign(d, { event_id: o.eventId, qty: qty, tier_id: c.tierId, business: vendor ? d.business : undefined }); },
        done: function (ord) { showTicketOrder(ord, sh, draw); }
      });
    }
  }

  // Sends the buyer to the payment company's card page. The server only ever
  // hands out an address it has checked; this checks again before leaving.
  function goPay(order) {
    var u = safeLink(order && order.status === 'pending' ? order.pay_url : '');
    if (!u || !/^https:\/\/([a-z0-9-]+\.)*(paynow\.co\.zw|pesepay\.com)\//i.test(u)) return false;
    location.href = u;
    return true;
  }
  // Step 3 for tickets: the QR passes once paid, or the order waiting for its payment.
  function showTicketOrder(ord, sh, retry, back) {
    if (!back && goPay(ord)) return;
    var ev = ord.event || {}, where = [ev.starts_at ? fmtLong(ev.starts_at) : '', ev.venue].filter(Boolean).join(' · '), pic = ev.photo_id ? mediaUrl(ev.photo_id, true) : '';
    if (ord.tickets && ord.tickets.length) {
      var page = sh.view('pk-done'), passes = el('div', { class: 'tk-passes' });
      sh.back = null;
      page.appendChild(el('span', { class: 'pk-tickmark' }, [pkIcon('check')]));
      page.appendChild(el('h2', { class: 'pk-title', text: ord.tickets.length > 1 ? 'Your tickets are ready' : 'Your ticket is ready' }));
      page.appendChild(el('p', { class: 'pk-text', text: 'Payment confirmed, ' + tkDollars(ord.total_cents) + '. Show this at the door.' }));
      if (pic) page.appendChild(el('img', { class: 'pk-evpic', src: mediaUrl(ev.photo_id, false), alt: '', onerror: function () { this.remove(); } }));
      page.appendChild(el('p', { class: 'pk-text' }, [el('b', { text: ev.title || '' }), el('br'), where]));
      if (ord.test) page.appendChild(el('p', { class: 'pk-test', text: 'Practice ticket. It is not valid at the door.' }));
      page.appendChild(passes);
      ticketLibs().then(function () {
        ord.tickets.forEach(function (tk) {
          var kids = [barcodeSvg(tk.code), el('code', { class: 'tk-code-text', text: tk.code })], qr = qrImg(ticketCheckUrl(tk.code)), word = TK_TICKET_WORDS[tk.status] || '';
          if (qr) { kids.unshift(qr); kids.push(el('a', { class: 'tk-dl', href: qr.src, download: tk.code + '.png', text: 'Download ticket' })); }
          if (word) kids.push(el('small', { class: 'muted', text: ord.test ? 'Practice' : word }));
          passes.appendChild(el('div', { class: 'tk-pass' + (tk.status === 'used' || tk.status === 'void' ? ' used' : '') }, kids));
        });
      });
      page.appendChild(el('p', { class: 'pk-text', text: 'Order ' + ord.ref + '. We also keep it in your account.' }));
      page.appendChild(el('button', { type: 'button', class: 'btn btn-outline btn-block', text: 'Done', onclick: sh.close }));
      return;
    }
    if (ord.status === 'failed' || ord.status === 'cancelled') return pkFailed(sh, ord, retry);
    var pay = ord.pay_url ? pkGo(function () { goPay(ord); }) : null;
    if (pay) pay.say('Checkout · ' + tkDollars(ord.total_cents));
    pkWaiting(sh, {
      title: 'Order received', pay: pay, every: pay ? 4000 : 15000,
      text: pay ? 'Your ticket is held. Finish paying with your Visa or Mastercard and it opens here.'
        : 'Your ticket is held in your name. We contact you on your number to take the card payment, then your QR ticket opens on this page.',
      slip: { photo: pic, title: ev.title || 'Your ticket', sub: where, idLabel: 'Order', id: ord.ref, amountText: tkDollars(ord.total_cents), payer: ord.name, payLine: 'Waiting for payment', code: ord.ref },
      poll: '/api/ticket-orders/' + ord.ref, changed: function (n) { return n.status !== 'pending' || (n.tickets && n.tickets.length); }, update: function (n) { showTicketOrder(n, sh, retry); }
    });
  }
  function pkFailed(sh, ord, retry) {
    var page = sh.view('pk-done'); sh.back = null;
    page.appendChild(el('h2', { class: 'pk-title', text: ord.status === 'failed' ? 'Payment not completed' : 'Order cancelled' }));
    page.appendChild(el('p', { class: 'pk-text', text: (ord.error ? ord.error + '. ' : '') + 'Nothing was taken from your card. Order ' + ord.ref + '.' }));
    if (retry) { var b = pkGo(retry); b.say('Try again'); page.appendChild(b); }
    page.appendChild(el('button', { type: 'button', class: 'btn btn-outline btn-block', text: 'Close', onclick: sh.close }));
  }

  // Reopen an order from the payment page's return link (?order=REF on the event page).
  function openTicketOrder(ord, back) {
    var sh = !EDIT && ord && pkPage();
    if (sh) showTicketOrder(ord, sh, null, back);
  }
  // Opened from a shared link: go straight to that event's tickets.
  function ticketIntent(o) {
    if (!o || !/[?&](tickets|vendors)=/.test(location.search)) return;
    if (/[?&]vendors=/.test(location.search)) o.vendors = true;
    setTimeout(function () { if (o.eventId) openTicketTiers(o); }, 300);
  }

  if (!EDIT && !/^\/admin/.test(location.pathname)) {
    document.addEventListener('click', function (e) {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      var a = e.target.closest && e.target.closest('a[href]');
      if (!isTicketLink(a)) return;
      if (!isTicketSite(a.href)) return; // another site opens in a new tab as usual
      e.preventDefault();
      openTicketWindow(a.href);
    });
  }

  // Coming back from Paynow lands on the event page with ?order=REF: fetch the
  // ticket order and reopen the paywall on its codes (the shop page handles
  // its own ?order= for merch).
  if (!EDIT && !/^\/(admin|shop)/.test(location.pathname)) {
    var wantOrder = new URLSearchParams(location.search).get('order');
    if (wantOrder && /^RDL[0-9A-F]{8,64}$/.test(wantOrder)) {
      setTimeout(function () {
        api('/api/ticket-orders/' + wantOrder).then(function (ord) { openTicketOrder(ord, true); }, function () { /* not a ticket order */ });
      }, 600);
    }
  }


  // ---------- button icons ----------
  // A line icon in front of buttons and action links across the site, picked
  // from where the link goes or what it says (the wording can be changed in
  // the admin panel, so this runs on whatever is on the page, including
  // buttons added later). Fixed markup from BI below, never from the admin panel.
  var BI = {
    ticket: '<path d="M3 8a2 2 0 0 0 2-2h14a2 2 0 0 0 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 0-2 2H5a2 2 0 0 0-2-2v-2a2 2 0 0 0 0-4z"/><path d="M14 6v12" stroke-dasharray="2 2"/>',
    table: '<path d="M3 9h18M5 9l-1 11M19 9l1 11M8 9v6h8V9"/><path d="M12 9V5"/><circle cx="12" cy="4" r="1"/>',
    link: '<path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>',
    history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/>',
    bag: '<path d="M6 7h12l1 14H5z"/><path d="M9 7V6a3 3 0 0 1 6 0v1"/>',
    bagplus: '<path d="M6 7h12l1 14H5z"/><path d="M9 7V6a3 3 0 0 1 6 0v1M12 11v6M9 14h6"/>',
    lock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
    back: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
    home: '<path d="M3 11 12 4l9 7"/><path d="M5 10v10h14V10M10 20v-6h4v6"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
    phone: '<path d="M5 3h4l2 5-2.5 1.5a11 11 0 0 0 6 6L16 13l5 2v4a2 2 0 0 1-2 2A18 18 0 0 1 3 5a2 2 0 0 1 2-2z"/>',
    chat: '<path d="M4 5h16v11H9l-5 4z"/>',
    bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 21h4"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13 7 4 4"/>',
    share: '<circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M8.2 10.8 15.8 6.2M8.2 13.2l7.6 4.6"/>',
    download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
    filter: '<path d="M4 5h16l-6 8v6l-4-2v-4z"/>',
    app: '<rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M11 18h2"/>',
    ig: '<rect x="3" y="3" width="18" height="18" rx="5.5"/><circle cx="12" cy="12" r="4.2"/><circle cx="17.4" cy="6.6" r=".6"/>',
    wa: '<path d="M4.2 19.8l1.1-3.9a8.2 8.2 0 1 1 3 2.9z"/><path d="M9.5 8.5c0 3 2.5 6 6 6"/>',
    pin: '<path d="M12 21s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12z"/><circle cx="12" cy="9" r="2.5"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    chev: '<path d="M6 9l6 6 6-6"/>',
    userplus: '<circle cx="10" cy="8" r="4"/><path d="M3 20c0-4 3-6 7-6M18 9v6M15 12h6"/>'
  };
  var BI_RULES = [
    [function (h) { return /^tel:/.test(h); }, 'phone'],
    [function (h) { return /^mailto:|mail\.google\.com/.test(h); }, 'mail'],
    [function (h, x) { return /copied/.test(x); }, 'check'],
    [function (h, x) { return /^[^\s@]+@[^\s@]+\.[a-z]+$/.test(x); }, 'mail'],
    [function (h, x) { return /maps\.|goo\.gl/.test(h) || /zimbabwe$|harare|bulawayo/.test(x); }, 'pin'],
    [function (h, x) { return /keep me posted|notify/.test(x); }, 'bell'],
    [function (h, x) { return /copy the code|^copy$/.test(x); }, 'copy'],
    [function (h, x) { return /copy/.test(x); }, 'link'],
    [function (h, x) { return /table/.test(x); }, 'table'],
    [function (h, x) { return /ticket/.test(x); }, 'ticket'],
    [function (h, x) { return /whatsapp|updates/.test(x) || /wa\.me|whatsapp\.com/.test(h); }, 'wa'],
    [function (h, x) { return /^@|instagram/.test(x) || /instagram\.com/.test(h); }, 'ig'],
    [function (h, x) { return /innbucks|open.*app/.test(x) || /^com\.innbucks/.test(h); }, 'app'],
    [function (h, x) { return /add to bag/.test(x); }, 'bagplus'],
    [function (h, x) { return /checkout|^pay\b/.test(x); }, 'lock'],
    [function (h, x) { return /keep shopping|back to the shop|^back|go back/.test(x); }, 'back'],
    [function (h, x) { return /home/.test(x) || h === '/'; }, 'home'],
    [function (h, x) { return /clear/.test(x); }, 'x'],
    [function (h, x) { return /try again/.test(x); }, 'refresh'],
    [function (h, x) { return /load more|more photos/.test(x); }, 'plus'],
    [function (h, x) { return /change/.test(x); }, 'edit'],
    [function (h, x) { return /enquire|ask|message|contact/.test(x); }, 'chat'],
    [function (h, x) { return /history|past/.test(x) || /#past/.test(h); }, 'history'],
    [function (h, x) { return /experience/.test(x) || /#experience|category=experience/.test(h); }, 'star'],
    [function (h, x) { return /photo|gallery/.test(x) || /\/gallery/.test(h); }, 'image'],
    [function (h, x) { return /shop|merch|bag/.test(x) || /\/shop/.test(h); }, 'bag'],
    [function (h, x) { return /event|upcoming/.test(x) || /#upcoming|\/events/.test(h); }, 'calendar'],
    [function (h, x) { return /share/.test(x); }, 'share'],
    [function (h, x) { return /download/.test(x); }, 'download'],
    [function (h, x) { return /filter/.test(x); }, 'filter'],
    [function (h, x) { return /details|view|see/.test(x); }, 'eye']
  ];
  var BI_SEL = '.btn, .mcard-btn, .mcard-chip, .view-all, .back-link, .mail-opt, .updates-link, .upd-send, .shop-filter-btn, .footer-col a';
  function biEl(name, cls) {
    var span = document.createElement('span');
    span.className = 'bi' + (cls ? ' ' + cls : ''); span.setAttribute('aria-hidden', 'true'); span.setAttribute('data-n', name);
    span.innerHTML = '<svg viewBox="0 0 24 24">' + (BI[name] || '') + '</svg>';
    return span;
  }
  function biPick(node) {
    var x = (node.textContent || '').trim().toLowerCase();
    var h = node.getAttribute('href') || '';
    for (var i = 0; i < BI_RULES.length; i++) if (BI_RULES[i][0](h, x)) return BI_RULES[i][1];
    return '';
  }
  function biApply(node) {
    if (node.closest('.admin, .tk-pick, [data-no-ic]')) return;
    var cur = node.querySelector(':scope > .bi');
    // Buttons that bring their own icon or flag keep it.
    if (!cur && node.querySelector('svg, .flag, .ic, img')) return;
    var name = biPick(node);
    if (cur && cur.getAttribute('data-n') === name) return;
    if (cur) cur.remove();
    if (!name) return;
    var span = document.createElement('span');
    span.className = 'bi'; span.setAttribute('aria-hidden', 'true'); span.setAttribute('data-n', name);
    span.innerHTML = '<svg viewBox="0 0 24 24">' + BI[name] + '</svg>';
    node.insertBefore(span, node.firstChild);
  }
  function biScan(root) {
    if (root.matches && root.matches(BI_SEL)) biApply(root);
    if (root.querySelectorAll) root.querySelectorAll(BI_SEL).forEach(biApply);
  }
  if (!EDIT && !/^\/admin/.test(location.pathname) && window.MutationObserver) {
    var biBusy = false;
    var biObs = new MutationObserver(function (list) {
      if (biBusy) return;
      biBusy = true;
      list.forEach(function (m) {
        var tgt = m.target.nodeType === 1 ? m.target : m.target.parentNode;
        if (tgt && tgt.closest) { var b = tgt.closest(BI_SEL); if (b) biApply(b); }
        m.addedNodes.forEach(function (n) { if (n.nodeType === 1) biScan(n); });
      });
      biBusy = false;
    });
    biObs.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    document.addEventListener('DOMContentLoaded', function () { biScan(document.body); });
    if (document.body) biScan(document.body);
  }

  // The buyer's account credit, when they are logged in (0 otherwise).
  function myCredit() {
    return fetch('/api/buyer/credits', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (c) { return c ? c.balance_cents : 0; }).catch(function () { return 0; });
  }

  // ---------- receipt ----------
  // The slip shown after a payment (the shop) and after a ticket request (the
  // ticket step): confetti heading, a dashed tear line, the ID / amount / date,
  // who paid, and a barcode. Built here so the shop, the account page and the
  // ticket step all show the same thing. It never says anything was paid unless
  // the caller passes that wording.
  function seeded(text) {
    var h = 2166136261;
    for (var i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    return function () { h ^= h << 13; h >>>= 0; h ^= h >>> 17; h ^= h << 5; h >>>= 0; return h; };
  }
  function barcode(text) {
    var src = String(text || 'RNB');
    var rnd = seeded(src);
    var bars = [];
    for (var i = 0; i < 54; i += 1) bars.push(el('i', { style: 'width:' + (1 + rnd() % 3) + 'px' }));
    return el('div', { class: 'rc-barcode' }, [
      el('div', { class: 'rc-bars', 'aria-hidden': 'true' }, bars),
      /\d/.test(src) ? el('span', { class: 'rc-digits', text: src.replace(/\D/g, '').slice(0, 14) }) : null
    ]);
  }
  function receipt(o) {
    o = o || {};
    function cell(label, value, cls) {
      if (!value) return null;
      return el('div', { class: 'rc-cell ' + (cls || '') }, [
        el('span', { class: 'rc-label', text: label }),
        el('b', { class: 'rc-value', text: value })
      ]);
    }
    // What is being bought, one line each, with its own photo (merch orders).
    var items = (o.items || []).length ? el('div', { class: 'rc-items' }, o.items.map(function (i) {
      return el('div', { class: 'rc-item' }, [
        i.photo ? el('img', { src: i.photo, alt: '' }) : null,
        el('span', {}, [el('b', { text: i.name }), i.detail ? el('small', { text: i.detail }) : null]),
        i.amount ? el('b', { text: i.amount }) : null
      ]);
    })) : null;
    var grid = el('div', { class: 'rc-grid' }, [
      cell(o.idLabel || 'ORDER ID', o.id),
      cell('Amount', o.amountText, o.id ? 'end' : 'wide'),
      cell(o.whenLabel || 'DATE & TIME', o.whenText, 'wide')
    ]);
    var pay = o.payer ? el('div', { class: 'rc-pay' }, [
      /master/i.test(o.payLine || '') ? el('span', { class: 'rc-dots', 'aria-hidden': 'true' }, [el('i'), el('i')]) : null,
      el('div', { class: 'rc-pay-txt' }, [el('b', { text: o.payer }), o.payLine ? el('small', { text: o.payLine }) : null])
    ]) : null;
    return el('div', { class: 'rc' + (o.tone ? ' rc-' + o.tone : '') }, [
      el('div', { class: 'rc-top' }, [
        o.photo ? el('img', { class: 'rc-photo', src: o.photo, alt: '' }) : null,
        el('h3', { class: 'rc-thanks', text: o.title || 'Thank you!' }),
        o.sub ? el('p', { class: 'rc-sub', text: o.sub }) : null
      ]),
      el('div', { class: 'rc-tear', 'aria-hidden': 'true' }),
      el('div', { class: 'rc-body' }, [items, grid, pay]),
      el('div', { class: 'rc-tear', 'aria-hidden': 'true' }),
      el('div', { class: 'rc-foot' }, [barcode(o.code || o.id || 'RNB')])
    ]);
  }

  window.RNB = {
    t: t, el: el, api: api, mediaUrl: mediaUrl, fmtLong: fmtLong, fmtDay: fmtDay, fmtMonth: fmtMonth,
    icon2: biEl, safeLink: safeLink, eventCard: eventCard, flyerStrip: flyerStrip, eventButtons: eventButtons, galleryItem: galleryItem, merchCard: merchCard, money: mcMoney, ticketActions: ticketActions, ticketIntent: ticketIntent, ticketInfo: ticketInfo, pkIcon: pkIcon, photoCard: photoCard, renderFooter: renderFooter, openUpdates: openUpdates, receipt: receipt, page: pkPage, details: pkDetails, waiting: pkWaiting, failed: pkFailed, item: openItem, visitor: visitorP, waLink: waLink
  };

  renderHeader();
  var pageSettings = null;
  try { pageSettings = JSON.parse(document.getElementById('rnb-settings').textContent); } catch (e) { /* the page came without them */ }
  renderFooter(pageSettings);
  if (!document.body.hasAttribute('data-no-settings')) {
    api('/api/settings').then(function (s) { if (window.Season) window.Season.set(s.season); renderFooter(s); }).catch(function () { /* keep defaults */ });
  }
})();
