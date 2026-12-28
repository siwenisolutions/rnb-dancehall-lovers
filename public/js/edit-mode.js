/* Website text preview for the admin panel (loaded only with ?rnbedit=1).
 *
 * The admin panel shows each section of the real website in a frame. This
 * script, running inside that frame:
 *   - shows only the section being edited (?only=<CSS selector>),
 *   - marks every editable piece of text with a dotted outline,
 *   - tells the admin panel which text was tapped, and how tall the section is,
 *   - shows new wording live while it is being typed.
 * It changes nothing on the server; saving is done by the admin panel.
 */
(function () {
  'use strict';

  var params = new URLSearchParams(location.search);
  var only = params.get('only') || '';
  var parentWin = window.parent !== window ? window.parent : null;
  function post(msg) {
    if (!parentWin) return;
    msg.rnb = msg.rnb || 'info';
    parentWin.postMessage(msg, location.origin);
  }

  // ---------- look ----------
  var css = document.createElement('style');
  css.textContent = [
    '[data-rnb-k]:not(.rnb-k-box), .rnb-k-box > *{outline:2px dashed rgba(193,31,214,.75); outline-offset:3px; border-radius:4px; cursor:pointer; transition:outline-color .15s, background-color .15s;}',
    '[data-rnb-k]:not(.rnb-k-box):hover, .rnb-k-box:hover > *{outline-color:#c11fd6; outline-style:solid; background-color:rgba(193,31,214,.12);}',
    '.rnb-k-box{display:contents;}',
    '[data-rnb-k].rnb-active:not(.rnb-k-box), .rnb-k-box.rnb-active > *{outline:3px solid #c11fd6; background-color:rgba(193,31,214,.18);}',
    // Picture spots and settings panels get a black dashed outline.
    '[data-rnb-slot],[data-rnb-set],[data-rnb-link]{outline:2px dashed rgba(10,10,15,.8); outline-offset:2px; border-radius:6px; cursor:pointer; transition:outline-color .15s, background-color .15s;}',
    '[data-rnb-slot]:hover,[data-rnb-set]:hover,[data-rnb-link]:hover{outline-color:#0a0a0f; outline-style:solid; background-color:rgba(10,10,15,.10);}',
    '[data-rnb-slot].rnb-active,[data-rnb-set].rnb-active,[data-rnb-link].rnb-active{outline:3px solid #0a0a0f; background-color:rgba(10,10,15,.14);}',
    // Links marked data-link open the address editor (green, so they don't
    // look like picture spots).
    '[data-rnb-link]{outline-color:rgba(15,118,110,.85);}',
    '[data-rnb-link]:hover{outline-color:#0f766e; background-color:rgba(15,118,110,.10);}',
    '[data-rnb-link].rnb-active{outline-color:#0f766e; background-color:rgba(15,118,110,.16);}',
    '[data-rnb-hide]{display:none !important;}',
    '.rnb-only header[data-site]{position:relative !important; top:auto !important;}',
    'html.rnb-only, .rnb-only body{min-height:0 !important;}',
    '.rnb-only body{padding-bottom:0 !important; overflow-x:hidden;}'
  ].join('\n');
  document.head.appendChild(css);

  // ---------- show one section ----------
  var leaves = [];
  if (only) {
    try { leaves = [].slice.call(document.querySelectorAll(only)); } catch (e) { leaves = []; }
  }
  if (leaves.length) {
    document.documentElement.classList.add('rnb-only');
    var keep = new Set();
    leaves.forEach(function (n) { for (; n && n !== document.body; n = n.parentElement) keep.add(n); });
    keep.forEach(function (n) {
      var p = n.parentElement;
      if (!p) return;
      [].forEach.call(p.children, function (c) {
        if (!keep.has(c) && c.tagName !== 'SCRIPT' && c.tagName !== 'STYLE') c.setAttribute('data-rnb-hide', '');
      });
    });
    // Space that only made sense with the rest of the page around it.
    leaves.forEach(function (n, i) {
      if (n.classList.contains('hero') || n.tagName === 'HEADER') return;
      var cs = getComputedStyle(n);
      if (parseFloat(cs.marginTop) > 0) n.style.setProperty('margin-top', i === 0 ? '0' : '24px', 'important');
      if (parseFloat(cs.paddingTop) > 32) n.style.setProperty('padding-top', '32px', 'important');
      if (parseFloat(cs.paddingBottom) > 48) n.style.setProperty('padding-bottom', '40px', 'important');
    });
  }
  // On a phone the menu hides behind the ☰ button: open it so its words show.
  if (leaves.some(function (n) { return n.tagName === 'HEADER'; })) {
    var nl = document.getElementById('navLinks'), bb = document.getElementById('burgerBtn');
    if (nl) nl.classList.add('is-open');
    if (bb) { bb.classList.add('is-open'); bb.setAttribute('aria-expanded', 'true'); }
  }
  function hidden(node) { return !!(node.closest && node.closest('[data-rnb-hide]')); }

  // ---------- words added by the page's scripts ----------
  // common.js wraps them as keywords in edit mode.
  var MARK = /([a-z0-9_]+)([\s\S]*?)/g;
  var PLAIN_PARENTS = { TITLE: 1, SCRIPT: 1, STYLE: 1, TEXTAREA: 1, OPTION: 1 };
  function strip(v) { return v.replace(MARK, '$2').replace(/[-]/g, ''); }
  function fixText(node) {
    var v = node.nodeValue;
    if (!v || v.indexOf('') < 0) return;
    var parent = node.parentNode;
    if (!parent) return;
    if (PLAIN_PARENTS[parent.nodeName] || (parent.closest && parent.closest('svg'))) { node.nodeValue = strip(v); return; }
    var frag = document.createDocumentFragment();
    var last = 0;
    v.replace(MARK, function (m, key, words, at) {
      if (at > last) frag.appendChild(document.createTextNode(strip(v.slice(last, at))));
      var span = document.createElement('span');
      span.setAttribute('data-rnb-k', key);
      span.setAttribute('data-rnb-client', '');
      span.textContent = words;
      frag.appendChild(span);
      last = at + m.length;
      return m;
    });
    if (last < v.length) frag.appendChild(document.createTextNode(strip(v.slice(last))));
    parent.replaceChild(frag, node);
  }
  function fixAttrs(elem) {
    if (!elem.attributes) return;
    [].forEach.call(elem.attributes, function (a) {
      if (a.value.indexOf('') >= 0) elem.setAttribute(a.name, strip(a.value));
    });
  }
  function fixTree(root) {
    if (root.nodeType === 3) return fixText(root);
    if (root.nodeType !== 1) return;
    fixAttrs(root);
    root.querySelectorAll('*').forEach(fixAttrs);
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    var texts = [];
    while (walker.nextNode()) texts.push(walker.currentNode);
    texts.forEach(fixText);
    // Videos in hidden parts would still download: stop them.
    root.querySelectorAll('video').forEach(function (v) {
      if (hidden(v)) { v.removeAttribute('src'); v.preload = 'none'; try { v.load(); } catch (e) { /* ignore */ } }
    });
  }
  function fixTitle() { if (document.title.indexOf('') >= 0) document.title = strip(document.title); }

  fixTree(document.documentElement);
  fixTitle();
  new MutationObserver(function (list) {
    list.forEach(function (m) {
      if (m.type === 'attributes') { if (m.target.nodeType === 1) fixAttrs(m.target); }
      else if (m.type === 'characterData') fixText(m.target);
      else m.addedNodes.forEach(fixTree);
    });
    tagAll();
    fixTitle();
    report();
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true });

  // ---------- tappable pictures, panels and settings ----------
  // Words are already marked by the server (data-rnb-k). This tags the rest:
  // picture spots (data-rnb-slot → photo editor) and settings-backed panels
  // like the footer contact, socials and ticket cards (data-rnb-set → form).
  function mark(el, attr, val) {
    if (el && !el.hasAttribute(attr)) el.setAttribute(attr, val);
  }
  function tagAll() {
    // Picture spots (website slots in db.js).
    mark(document.querySelector('.hero'), 'data-rnb-slot', 'hero');
    mark(document.querySelector('[data-spot="intro1"]'), 'data-rnb-slot', 'intro1');
    mark(document.querySelector('[data-spot="intro2"]'), 'data-rnb-slot', 'intro2');
    [].slice.call(document.querySelectorAll('.exp-card')).slice(0, 3).forEach(function (c, i) {
      mark(c, 'data-rnb-slot', 'exp' + (i + 1));
    });
    mark(document.querySelector('.promo-photo'), 'data-rnb-slot', 'promo');
    [].slice.call(document.querySelectorAll('.join .join-panel')).slice(0, 2).forEach(function (c, i) {
      mark(c, 'data-rnb-slot', 'join' + (i + 1));
    });
    mark(document.querySelector('#shopBanner') || document.querySelector('.shop-hero-img'), 'data-rnb-slot', 'shop');
    mark(document.querySelector('.sf-help'), 'data-rnb-slot', 'help');
    // The two hand-made ticket cards (class tkc1/tkc2 added by home.js):
    // the photo opens the picture editor, the rest opens the card's details.
    [1, 2].forEach(function (n) {
      var card = document.querySelector('.tkc' + n);
      if (!card) return;
      mark(card.querySelector('.ticket-photo') || card, 'data-rnb-slot', 'ticket' + n);
      mark(card, 'data-rnb-set', 'ticket' + n);
    });
    // Settings panels.
    mark(document.getElementById('heroText'), 'data-rnb-set', 'hero');
    mark(document.querySelector('.footer-socials'), 'data-rnb-set', 'social');
    mark(document.querySelector('.footer-grid .footer-col:last-child'), 'data-rnb-set', 'contact');
    [].slice.call(document.querySelectorAll('.updates-link')).forEach(function (n) { mark(n, 'data-rnb-set', 'contact'); });
    // Links whose address can be changed (data-link on the page markup).
    [].slice.call(document.querySelectorAll('[data-link]')).forEach(function (a) {
      if (!a.hasAttribute('data-rnb-link')) a.setAttribute('data-rnb-link', a.getAttribute('data-link'));
    });
  }
  tagAll();
  window.addEventListener('load', tagAll);

  // ---------- taps ----------
  document.addEventListener('click', function (e) {
    if (e.target.closest && e.target.closest('.tk-full')) return; // the ticket and merch page works as it does on the site
    // The deepest tagged thing under the tap wins: a word inside a picture
    // spot edits the word, the picture itself edits the photos.
    var cands = ['[data-rnb-k]', '[data-rnb-slot]', '[data-rnb-set]', '[data-rnb-link]']
      .map(function (s) { return e.target.closest && e.target.closest(s); })
      .filter(Boolean);
    if (cands.length) {
      var n = cands.reduce(function (a, b) { return a.contains(b) ? b : a; });
      e.preventDefault();
      e.stopPropagation();
      if (n.hasAttribute('data-rnb-k')) post({ rnb: 'edit', key: n.getAttribute('data-rnb-k') });
      else if (n.hasAttribute('data-rnb-slot')) post({ rnb: 'slot', slot: n.getAttribute('data-rnb-slot') });
      else if (n.hasAttribute('data-rnb-link')) post({ rnb: 'link', key: n.getAttribute('data-rnb-link') });
      else post({ rnb: 'set', key: n.getAttribute('data-rnb-set') });
      return;
    }
    // Links would leave the preview; buttons (menu, tabs, photos) still work.
    var a = e.target.closest && e.target.closest('a[href]');
    if (a) e.preventDefault();
  }, true);
  document.addEventListener('submit', function (e) { e.preventDefault(); }, true);

  // ---------- size and which words are on screen ----------
  function onScreen(node) {
    if (hidden(node)) return false;
    var boxes = node.classList.contains('rnb-k-box') ? [].slice.call(node.children) : [node];
    return boxes.some(function (b) { return b.getClientRects().length > 0 && getComputedStyle(b).visibility !== 'hidden'; });
  }
  function height() {
    if (!leaves.length) return document.documentElement.scrollHeight;
    var bottom = 0;
    var shown = leaves.concat([].slice.call(document.querySelectorAll('header[data-site], footer[data-site]')).filter(function (n) { return !hidden(n); }));
    shown.forEach(function (n) {
      var r = n.getBoundingClientRect();
      bottom = Math.max(bottom, r.bottom + window.scrollY + (parseFloat(getComputedStyle(n).marginBottom) || 0));
      // Drop-downs and other parts that stick out of their box (the phone menu).
      if (n.tagName === 'HEADER') n.querySelectorAll('*').forEach(function (c) {
        var cr = c.getBoundingClientRect();
        if (cr.height) bottom = Math.max(bottom, cr.bottom + window.scrollY);
      });
    });
    return Math.ceil(bottom) + 8;
  }
  var pending = false;
  function report() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(function () {
      pending = false;
      var keys = {};
      document.querySelectorAll('[data-rnb-k]').forEach(function (n) {
        if (onScreen(n)) keys[n.getAttribute('data-rnb-k')] = 1;
      });
      post({ rnb: 'size', h: height(), keys: Object.keys(keys) });
    });
  }
  if (window.ResizeObserver) new ResizeObserver(report).observe(document.body);
  window.addEventListener('load', report);
  report();
  // Photos and fonts keep arriving for a while.
  var ticks = 0;
  var timer = setInterval(function () { report(); if (++ticks > 10) clearInterval(timer); }, 700);

  // ---------- messages from the admin panel ----------
  window.addEventListener('message', function (e) {
    if (e.origin !== location.origin || e.source !== parentWin || !e.data) return;
    var d = e.data;
    if (d.rnb === 'set') {
      document.querySelectorAll('[data-rnb-k="' + d.key + '"]').forEach(function (n) {
        if (n.hasAttribute('data-rnb-client')) n.textContent = d.text;
        else n.innerHTML = d.html; // built (and escaped) by the admin panel
      });
      report();
    } else if (d.rnb === 'active') {
      document.querySelectorAll('.rnb-active').forEach(function (n) { n.classList.remove('rnb-active'); });
      if (d.key) {
        var first = null;
        document.querySelectorAll('[data-rnb-k="' + d.key + '"]').forEach(function (n) { n.classList.add('rnb-active'); if (!first && onScreen(n)) first = n; });
        if (first && d.scroll) {
          var box = first.classList.contains('rnb-k-box') && first.firstElementChild ? first.firstElementChild : first;
          box.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }
      }
    } else if (d.rnb === 'ping') report();
  });
})();
