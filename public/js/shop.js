/* Merch shop: items, bag, checkout and payment status (see shop.js on the server). */
(function () {
  'use strict';
  var R = window.RNB, el = R.el, t = R.t;
  var grid = document.getElementById('shopGrid');
  var sheet = document.getElementById('sheet'), body = document.getElementById('sheetBody');
  var fab = document.getElementById('bagFab'), fabText = document.getElementById('bagFabText');
  var shop = { products: [], methods: [], online: false, open: true };
  var bag = [];
  var pollTimer = null;

  // Line icons (fixed markup, never from the admin panel).
  var ICONS = {
    truck: '<path d="M3 6h11v10H3z"/><path d="M14 9h4l3 3.5V16h-7z"/><circle cx="7" cy="17.5" r="1.8"/><circle cx="17" cy="17.5" r="1.8"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    alert: '<path d="M12 7v6"/><path d="M12 16.5v.5"/>'
  };
  function icon(name) {
    var s = document.createElement('span');
    s.className = 'ic ic-' + name;
    s.setAttribute('aria-hidden', 'true');
    s.innerHTML = '<svg viewBox="0 0 24 24">' + ICONS[name] + '</svg>';
    return s;
  }
  function deliveryNote(extra) {
    return el('p', { class: 'shop-note' }, [icon('truck'), tx('shop_delivery', 'Delivery within 14 days') + (extra || '')]);
  }
  function money(c) { var v = c / 100; return '$' + (v % 1 ? v.toFixed(2) : String(v)); }
  function stamp(iso) {
    try {
      return new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Harare', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso || Date.now()));
    } catch (e) { return ''; }
  }
  function receipt(o) { return R.receipt ? R.receipt(o) : el('div'); }
  function priced(p) { return p.price_cents > 0; }
  function priceText(p) { return priced(p) ? money(p.price_cents) : tx('shop_soon', 'Price coming soon'); }
  // WhatsApp chat with the business number (from the site settings), for items without a price yet.
  var contactPhone = '+263 771 674 200';
  R.api('/api/settings').then(function (s) { if (s && s.phone) contactPhone = s.phone; }).catch(function () {});
  function enquireUrl(p) {
    var digits = String(contactPhone).replace(/\D/g, '').replace(/^0/, '263');
    return 'https://wa.me/' + digits + '?text=' + encodeURIComponent("Hi! I'm interested in the " + p.name + ' from your merch shop. When will it be available, and how much is it?');
  }
  function photo(id, thumb) { return R.mediaUrl(id, thumb); }
  function tx(key, fallback) { return t(key) || fallback; }

  // ---------- bag (kept on this phone) ----------
  try { bag = JSON.parse(localStorage.getItem('rnbBag') || '[]') || []; } catch (e) { bag = []; }
  function saveBag() { try { localStorage.setItem('rnbBag', JSON.stringify(bag)); } catch (e) { /* private mode */ } updateFab(); }
  function product(id) { return shop.products.filter(function (p) { return p.id === id; })[0]; }
  function bagLines() { return bag.filter(function (l) { var p = product(l.product_id); return p && priced(p); }); }
  function bagTotal() { return bagLines().reduce(function (n, l) { return n + product(l.product_id).price_cents * l.qty; }, 0); }
  function bagCount() { return bagLines().reduce(function (n, l) { return n + l.qty; }, 0); }
  function updateFab() {
    var n = bagCount();
    fab.hidden = n === 0;
    fabText.textContent = tx('shop_bag', 'Your bag') + ' · ' + n + ' · ' + money(bagTotal());
    var pill = document.getElementById('bagPillText');
    if (pill) pill.textContent = tx('shop_bag', 'Your bag') + ' · ' + n + (n ? ' · ' + money(bagTotal()) : '');
  }
  fab.addEventListener('click', showBag);

  // ---------- sheet ----------
  function open(nodes, title) {
    sheet.classList.remove('wide');
    sheet.classList.remove('checkout-sheet');
    body.textContent = '';
    if (title) body.appendChild(el('h2', { class: 'shop-h', id: 'sheetTitle', text: title }));
    nodes.forEach(function (n) { if (n) body.appendChild(n); });
    sheet.hidden = false;
    document.body.style.overflow = 'hidden';
    body.parentNode.scrollTop = 0;
  }
  function close() {
    sheet.hidden = true;
    document.body.style.overflow = '';
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
  }
  sheet.querySelectorAll('[data-close]').forEach(function (b) { b.addEventListener('click', close); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !sheet.hidden) close(); });

  function photoStrip(p) {
    var ids = p.photo_ids.length ? p.photo_ids : [null];
    var strip = el('div', { class: 'shop-photos' }, ids.map(function (id) {
      return id ? el('div', { class: 'shop-photo', style: "background-image:url('" + photo(id) + "')", role: 'img', 'aria-label': p.name })
        : el('div', { class: 'shop-photo empty' }, [el('span', { text: p.name })]);
    }));
    if (ids.length < 2) return strip;
    var dots = el('div', { class: 'flyer-dots' }, ids.map(function (x, i) { return el('span', { class: i ? '' : 'on' }); }));
    strip.addEventListener('scroll', function () {
      var i = Math.round(strip.scrollLeft / Math.max(1, strip.clientWidth));
      [].forEach.call(dots.children, function (d, j) { d.className = j === i ? 'on' : ''; });
    }, { passive: true });
    return el('div', { class: 'flyers many' }, [strip, dots]);
  }

  // ---------- items: categories, filters, sort ----------
  var CAT_NAMES = { clothing: 'Clothing', headwear: 'Caps & hats', accessories: 'Accessories', drinkware: 'Cups & bottles' };
  var SIZE_ORDER = ['XS', 'S', 'M', 'L', 'XL', 'XXL', '2XL', '3XL', '4XL'];
  var PRICE_BANDS = [
    { id: 'u10', label: 'Under $10', test: function (c) { return c > 0 && c < 1000; } },
    { id: '10-25', label: '$10 – $25', test: function (c) { return c >= 1000 && c < 2500; } },
    { id: '25-50', label: '$25 – $50', test: function (c) { return c >= 2500 && c < 5000; } },
    { id: '50+', label: '$50 and up', test: function (c) { return c >= 5000; } },
    { id: 'soon', label: 'Price coming soon', test: function (c) { return !(c > 0); } }
  ];
  var state = { cat: '', sizes: [], price: '', stock: false, sort: 'featured', q: '' };
  try { var qc = new URLSearchParams(location.search).get('cat'); if (qc && CAT_NAMES[qc]) state.cat = qc; } catch (e) { /* old browser */ }
  var catsBox = document.getElementById('shopCats');
  var filtersBox = document.getElementById('shopFilters');
  var countEl = document.getElementById('shopCount');
  var sortSel = document.getElementById('shopSort');
  var filterToggle = document.getElementById('filterToggle');
  var searchInput = document.getElementById('shopSearchInput');
  var seeAllBtn = document.getElementById('shopSeeAll');
  var shopNowBtn = document.getElementById('shopShopNow');
  var newestId = null;

  function band(id) { return PRICE_BANDS.filter(function (b) { return b.id === id; })[0]; }
  function matches(p, skip) {
    // The search box on the phones matches an item's name or its category.
    if (skip !== 'q' && state.q && (p.name + ' ' + (CAT_NAMES[p.category] || '')).toLowerCase().indexOf(state.q) === -1) return false;
    if (skip !== 'cat' && state.cat && p.category !== state.cat) return false;
    if (skip !== 'size' && state.sizes.length && !(p.sizes.length ? p.sizes.some(function (z) { return state.sizes.indexOf(z) !== -1; }) : state.sizes.indexOf('One size') !== -1)) return false;
    if (skip !== 'price' && state.price && !band(state.price).test(p.price_cents)) return false;
    if (skip !== 'stock' && state.stock && p.in_stock === false) return false;
    return true;
  }
  function sorted(list) {
    var l = list.slice();
    var price = function (p) { return p.price_cents > 0 ? p.price_cents : null; };
    if (state.sort === 'new') l.sort(function (a, b) { return b.id - a.id; });
    if (state.sort === 'low' || state.sort === 'high') {
      l.sort(function (a, b) {
        var x = price(a), y = price(b);
        if (x === null) return 1; if (y === null) return -1;
        return state.sort === 'low' ? x - y : y - x;
      });
    }
    // Sold-out items always go last.
    return l.sort(function (a, b) { return (a.in_stock === false) - (b.in_stock === false); });
  }
  function catsPresent() {
    var seen = {};
    shop.products.forEach(function (p) { if (p.category && CAT_NAMES[p.category]) seen[p.category] = (seen[p.category] || 0) + 1; });
    return Object.keys(CAT_NAMES).filter(function (k) { return seen[k]; }).map(function (k) { return { id: k, name: CAT_NAMES[k], n: seen[k] }; });
  }
  function sizesPresent() {
    var all = {}, one = false;
    shop.products.forEach(function (p) { if (!p.sizes.length) one = true; p.sizes.forEach(function (z) { all[z] = true; }); });
    var list = Object.keys(all).sort(function (a, b) {
      var x = SIZE_ORDER.indexOf(a.toUpperCase()), y = SIZE_ORDER.indexOf(b.toUpperCase());
      return (x === -1 ? 99 : x) - (y === -1 ? 99 : y) || a.localeCompare(b);
    });
    if (one && list.length) list.push('One size');
    return list;
  }
  function setCat(c) { state.cat = c; render(); }

  // The first photo of an item in a category, used as its round thumbnail on
  // the phones (site.css turns the pills into a row of circles there).
  function catPhoto(id) {
    var p = shop.products.filter(function (x) { return (!id || x.category === id) && x.photo_ids && x.photo_ids.length; })[0];
    return p ? photo(p.photo_ids[0], true) : '';
  }
  function renderCats() {
    catsBox.textContent = '';
    var cats = catsPresent();
    if (!cats.length) { catsBox.hidden = true; return; }
    catsBox.hidden = false;
    [{ id: '', name: 'All merch', n: shop.products.length }].concat(cats).forEach(function (c) {
      var img = catPhoto(c.id);
      catsBox.appendChild(el('button', { type: 'button', class: 'shop-cat', 'aria-pressed': state.cat === c.id ? 'true' : 'false', onclick: function () { setCat(c.id); } }, [
        el('span', { class: 'shop-cat-thumb', 'aria-hidden': 'true', style: img ? "background-image:url('" + img + "')" : '' }),
        el('span', { class: 'shop-cat-name', text: c.name }), el('small', { text: String(c.n) })
      ]));
    });
  }

  function group(title, nodes, extra) {
    return el('div', { class: 'sf-group' }, [el('div', { class: 'sf-head' }, [el('b', { text: title }), extra || null])].concat(nodes));
  }
  function renderFilters() {
    filtersBox.textContent = '';
    var any = state.cat || state.sizes.length || state.price || state.stock;
    filtersBox.appendChild(el('div', { class: 'sf-top' }, [
      el('b', { text: 'Filters' }),
      any ? el('button', { type: 'button', class: 'sf-clear', text: 'Clear all', onclick: function () { state = { cat: '', sizes: [], price: '', stock: false, sort: state.sort, q: state.q }; render(); } }) : null
    ]));
    var cats = catsPresent();
    if (cats.length) {
      filtersBox.appendChild(group('Category', [{ id: '', name: 'All merch' }].concat(cats).map(function (c) {
        var n = shop.products.filter(function (p) { return (!c.id || p.category === c.id) && matches(p, 'cat'); }).length;
        return el('label', { class: 'sf-radio' }, [
          el('input', { type: 'radio', name: 'sfcat', checked: state.cat === c.id, onchange: function () { setCat(c.id); } }),
          el('span', { text: c.name }), el('small', { text: String(n) })
        ]);
      })));
    }
    var sizes = sizesPresent();
    if (sizes.length) {
      filtersBox.appendChild(group('Size', [el('div', { class: 'sf-sizes' }, sizes.map(function (z) {
        var on = state.sizes.indexOf(z) !== -1;
        return el('button', { type: 'button', class: 'sf-size', 'aria-pressed': on ? 'true' : 'false', text: z, onclick: function () {
          if (on) state.sizes.splice(state.sizes.indexOf(z), 1); else state.sizes.push(z);
          render();
        } });
      }))]));
    }
    var bands = PRICE_BANDS.map(function (b) {
      return { b: b, n: shop.products.filter(function (p) { return b.test(p.price_cents) && matches(p, 'price'); }).length, all: shop.products.filter(function (p) { return b.test(p.price_cents); }).length };
    }).filter(function (x) { return x.all > 0; });
    if (bands.length > 1 || state.price) {
      var max = Math.max.apply(null, bands.map(function (x) { return x.n; }).concat([1]));
      filtersBox.appendChild(group('Price', [el('div', { class: 'sf-bars', 'aria-hidden': 'true' }, bands.map(function (x) {
        return el('i', { class: state.price === x.b.id ? 'on' : '', style: 'height:' + Math.max(8, Math.round(x.n / max * 100)) + '%' });
      }))].concat(bands.map(function (x) {
        return el('label', { class: 'sf-radio' }, [
          el('input', { type: 'radio', name: 'sfprice', checked: state.price === x.b.id, onclick: function () { state.price = state.price === x.b.id ? '' : x.b.id; render(); } }),
          el('span', { text: x.b.label }), el('small', { text: String(x.n) })
        ]);
      }))));
    }
    if (shop.products.some(function (p) { return p.in_stock === false; })) {
      filtersBox.appendChild(group('Availability', [el('label', { class: 'sf-toggle' }, [
        el('span', { text: 'In stock only' }),
        el('input', { type: 'checkbox', role: 'switch', checked: state.stock, onchange: function (e) { state.stock = e.target.checked; render(); } }),
        el('i', { 'aria-hidden': 'true' })
      ])]));
    }
    var helpBg = (shop.slots && shop.slots.help && shop.slots.help.length)
      ? "background-image:linear-gradient(rgba(10,8,16,.72),rgba(10,8,16,.72)),url('" + R.mediaUrl(shop.slots.help[0].id) + "');background-size:cover;background-position:center;"
      : '';
    filtersBox.appendChild(el('div', { class: 'sf-help', style: helpBg }, [
      el('b', { text: 'Need help?' }),
      el('p', { text: 'Sizes, bulk orders for your crew, or something you want back in stock. Message us on WhatsApp.' }),
      el('a', { href: enquireUrl({ name: 'merch' }).replace(/text=.*/, 'text=' + encodeURIComponent('Hi! I have a question about your merch.')), target: '_blank', rel: 'noopener', text: 'Chat on WhatsApp →' })
    ]));
  }

  function renderFeature() {
    var box = document.getElementById('shopFeature');
    var p = shop.products.filter(function (x) { return x.id === newestId; })[0];
    if (!p) { box.hidden = true; return; }
    box.textContent = '';
    box.href = '/shop?item=' + p.id;
    box.appendChild(el('span', { class: 'sfeat-img', style: p.photo_ids.length ? "background-image:url('" + photo(p.photo_ids[0], true) + "')" : '' }));
    box.appendChild(el('span', { class: 'sfeat-txt' }, [el('small', { text: 'New drop' }), el('b', { text: p.name }), el('span', null, [priced(p) ? null : R.icon2('clock'), priceText(p)])]));
    box.appendChild(el('span', { class: 'sfeat-go', 'aria-hidden': 'true', text: '→' }));
    box.onclick = function (e) { e.preventDefault(); showItem(p); };
    box.hidden = false;
  }

  function render() {
    grid.textContent = '';
    if (!shop.open || !shop.products.length) {
      catsBox.hidden = true; filtersBox.hidden = true;
      document.querySelector('.shop-toolbar').hidden = true;
      grid.appendChild(el('div', { class: 'empty-state' }, [el('b', { text: tx('shop_empty', 'New merch is on the way.') })]));
      return;
    }
    renderCats();
    renderFilters();
    var list = sorted(shop.products.filter(function (p) { return matches(p); }));
    countEl.textContent = list.length === shop.products.length ? list.length + (list.length === 1 ? ' item' : ' items') : list.length + ' of ' + shop.products.length + ' items';
    if (!list.length) {
      grid.appendChild(el('div', { class: 'empty-state' }, [el('b', { text: 'Nothing matches those filters.' }),
        el('button', { type: 'button', class: 'btn btn-outline', text: 'Clear filters', onclick: function () {
          state = { cat: '', sizes: [], price: '', stock: false, sort: state.sort, q: '' };
          if (searchInput) searchInput.value = '';
          render();
        } })]));
      return;
    }
    var delivery = tx('shop_delivery_short', '14 days');
    list.forEach(function (p) {
      // Grid cards show no pay button; tapping one opens the product's own
      // sheet, where the buy/pay actions live.
      grid.appendChild(R.merchCard(p, { newest: newestId, delivery: delivery, onOpen: showItem }));
    });
  }
  sortSel.addEventListener('change', function () { state.sort = sortSel.value; render(); });
  filterToggle.addEventListener('click', function () {
    var open = filtersBox.classList.toggle('open');
    filterToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  // Search box (shown on the phones): filters the grid as you type.
  if (searchInput) searchInput.addEventListener('input', function () {
    state.q = searchInput.value.trim().toLowerCase();
    render();
  });
  // "See all" clears the search and the category, showing the whole shop.
  if (seeAllBtn) seeAllBtn.addEventListener('click', function () {
    state = { cat: '', sizes: [], price: '', stock: false, sort: state.sort, q: '' };
    if (searchInput) searchInput.value = '';
    render();
  });
  // "Shop Now" on the banner scrolls down to the products.
  if (shopNowBtn) shopNowBtn.addEventListener('click', function () {
    var main = document.querySelector('.shop-main');
    if (main) main.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  document.getElementById('bagPill').addEventListener('click', showBag);

  // One item as a proper product page: thumbnails and a large photo on the left,
  // name, price, size, quantity and the buy buttons on the right, then details
  // tabs and other items you may like.
  function gallery(p) {
    var ids = p.photo_ids.length ? p.photo_ids : [null];
    var main = el('div', { class: 'pdp-main', role: 'img', 'aria-label': p.name });
    var thumbs = el('div', { class: 'pdp-thumbs' });
    function pick(i) {
      var id = ids[i];
      main.style.backgroundImage = id ? "url('" + photo(id) + "')" : '';
      main.classList.toggle('empty', !id);
      [].forEach.call(thumbs.children, function (t, j) { t.setAttribute('aria-pressed', j === i ? 'true' : 'false'); });
    }
    ids.forEach(function (id, i) {
      if (ids.length < 2) return;
      var t = el('button', { type: 'button', class: 'pdp-thumb', 'aria-label': 'Photo ' + (i + 1), style: id ? "background-image:url('" + photo(id, true) + "')" : '' });
      t.addEventListener('click', function () { pick(i); });
      thumbs.appendChild(t);
    });
    var n = 0;
    if (ids.length > 1) {
      var go = function (d) { n = (n + d + ids.length) % ids.length; pick(n); };
      main.appendChild(el('button', { type: 'button', class: 'pdp-arrow l', 'aria-label': 'Previous photo', text: '‹', onclick: function (e) { e.stopPropagation(); go(-1); } }));
      main.appendChild(el('button', { type: 'button', class: 'pdp-arrow r', 'aria-label': 'Next photo', text: '›', onclick: function (e) { e.stopPropagation(); go(1); } }));
      thumbs.addEventListener('click', function (e) { var i = [].indexOf.call(thumbs.children, e.target.closest('.pdp-thumb')); if (i >= 0) n = i; });
    }
    pick(0);
    if (!ids[0]) main.appendChild(el('span', { text: p.name }));
    return el('div', { class: 'pdp-gallery' + (ids.length > 1 ? '' : ' single') }, ids.length > 1 ? [thumbs, main] : [main]);
  }

  function tabs(p) {
    var methods = (shop.methods || []).map(function (m) { return m.name || m.label || m; }).join(', ');
    var panels = {
      'Details': [
        el('ul', { class: 'pdp-list' }, [
          p.category && CAT_NAMES[p.category] ? el('li', { text: CAT_NAMES[p.category] }) : null,
          p.sizes.length ? el('li', { text: 'Sizes: ' + p.sizes.join(', ') }) : el('li', { text: 'One size' }),
          el('li', { text: 'Official RnB Dancehall Lovers merch' })])],
      'Delivery': [el('p', { text: tx('shop_delivery', 'Delivery within 14 days') + '. We confirm the details with you on WhatsApp after you order.' })],
      'Payment': [el('p', { text: methods ? 'Pay with ' + methods + '. Your order is only marked paid once the payment is confirmed.' : 'Pay securely when you check out.' })]
    };
    var bar = el('div', { class: 'pdp-tabbar', role: 'tablist' }), pane = el('div', { class: 'pdp-pane', role: 'tabpanel' });
    function show(k) {
      [].forEach.call(bar.children, function (b) { b.setAttribute('aria-selected', b.textContent === k ? 'true' : 'false'); });
      pane.textContent = ''; panels[k].forEach(function (n) { if (n) pane.appendChild(n); });
    }
    Object.keys(panels).forEach(function (k) { bar.appendChild(el('button', { type: 'button', role: 'tab', text: k, onclick: function () { show(k); } })); });
    show('Details');
    return el('div', { class: 'pdp-tabs' }, [bar, pane]);
  }

  function related(p) {
    var list = shop.products.filter(function (x) { return x.id !== p.id && x.in_stock !== false; }).slice(0, 4);
    if (!list.length) return null;
    return el('div', { class: 'pdp-related' }, [
      el('h3', { class: 'pdp-h3', text: 'You may also like' }),
      el('div', { class: 'pdp-rel-grid' }, list.map(function (x) {
        var c = el('button', { type: 'button', class: 'pdp-rel', onclick: function () { showItem(x); } }, [
          el('span', { class: 'pdp-rel-img', style: x.photo_ids[0] ? "background-image:url('" + photo(x.photo_ids[0], true) + "')" : '' }),
          el('span', { class: 'pdp-rel-name', text: x.name }),
          el('span', { class: 'pdp-rel-price', text: priceText(x) })]);
        return c;
      }))
    ]);
  }

  function showItem(p) {
    var soldOut = p.in_stock === false, unpriced = !priced(p);
    var size = p.sizes.length === 1 ? p.sizes[0] : '', qty = 1;
    var msg = el('p', { class: 'shop-msg', hidden: true });
    var sizeLabel = el('span', { class: 'pdp-sel', text: size });
    var sizeBox = null;
    if (!soldOut && p.sizes.length) {
      sizeBox = el('div', { class: 'shop-sizes', role: 'radiogroup', 'aria-label': 'Size' }, p.sizes.map(function (z) {
        var b = el('button', { type: 'button', role: 'radio', 'aria-checked': z === size ? 'true' : 'false', text: z });
        b.addEventListener('click', function () {
          size = z; sizeLabel.textContent = z;
          sizeBox.querySelectorAll('button').forEach(function (x) { x.setAttribute('aria-checked', x === b ? 'true' : 'false'); });
          msg.hidden = true;
        });
        return b;
      }));
    }
    var qtyText = el('span', { class: 'qty-n', text: '1' });
    function setQty(n) { qty = Math.max(1, Math.min(20, n)); qtyText.textContent = String(qty); }
    function putInBag() {
      if (p.sizes.length && !size) { msg.textContent = 'Choose your size first.'; msg.hidden = false; return false; }
      var same = bag.filter(function (l) { return l.product_id === p.id && l.size === size; })[0];
      if (same) same.qty = Math.min(20, same.qty + qty);
      else bag.push({ product_id: p.id, size: size, qty: qty });
      saveBag();
      return true;
    }
    var actions = [];
    if (soldOut) {
      actions = [el('p', { class: 'shop-desc', text: 'This one has sold out. Message us on WhatsApp and we’ll tell you when it’s back.' }),
        el('a', { class: 'btn btn-primary btn-block', href: enquireUrl(p).replace(/text=.*/, 'text=' + encodeURIComponent('Hi! Please let me know when the ' + p.name + ' is back in stock.')), target: '_blank', rel: 'noopener', text: 'Tell me when it’s back' })];
    } else {
      var pick = [
        sizeBox ? el('div', { class: 'pdp-row' }, [el('b', { text: 'Size: ' }), sizeLabel]) : null, sizeBox,
        el('div', { class: 'pdp-row' }, [el('b', { text: 'Quantity' })]),
        el('div', { class: 'shop-qty' }, [
          el('button', { type: 'button', 'aria-label': 'One less', text: '−', onclick: function () { setQty(qty - 1); } }), qtyText,
          el('button', { type: 'button', 'aria-label': 'One more', text: '+', onclick: function () { setQty(qty + 1); } })]),
        msg
      ];
      if (unpriced) {
        // No price yet (POA): the buyer can reserve and pay once we confirm the
        // amount with them on WhatsApp, or just ask us about the item.
        var reserve = el('button', { class: 'btn pdp-add', type: 'button' }, [icon('bag'), el('span', { text: tx('shop_reserve', 'Reserve now') })]);
        reserve.addEventListener('click', function () {
          if (p.sizes.length && !size) { msg.textContent = 'Choose your size first.'; msg.hidden = false; return; }
          showReserve(p, size, qty);
        });
        var enquire = el('a', { class: 'btn btn-outline pdp-buy', href: enquireUrl(p), target: '_blank', rel: 'noopener', text: tx('shop_enquire', 'Enquire on WhatsApp') });
        actions = [el('p', { class: 'shop-desc', text: tx('shop_poa_note', 'Price to be confirmed. Reserve it now and we’ll confirm the price with you on WhatsApp before you pay.') })]
          .concat(pick, [reserve, enquire, el('div', { class: 'pdp-perks' }, [
            el('span', {}, [icon('truck'), el('small', {}, [el('b', { text: 'Delivery' }), tx('shop_delivery_short', '14 days')])]),
            el('span', {}, [icon('check'), el('small', {}, [el('b', { text: 'No charge now' }), 'You pay once we confirm'])]),
          ])]);
      } else {
        var add = el('button', { class: 'btn pdp-add', type: 'button' }, [icon('bag'), el('span', { text: tx('shop_add', 'Add to bag') })]);
        add.addEventListener('click', function () { if (putInBag()) showBag(p.name + (size ? ' (' + size + ')' : '') + ' added.'); });
        var buy = el('button', { class: 'btn btn-outline pdp-buy', type: 'button', text: tx('shop_pay', 'Checkout') + ' · ' + money(p.price_cents) });
        buy.addEventListener('click', function () { if (putInBag()) openMerch(); });
        actions = pick.concat([
          add, buy,
          el('div', { class: 'pdp-perks' }, [
            el('span', {}, [icon('truck'), el('small', {}, [el('b', { text: 'Delivery' }), tx('shop_delivery_short', '14 days')])]),
            el('span', {}, [icon('check'), el('small', {}, [el('b', { text: 'Secure payment' }), 'Confirmed before we pack'])])])
        ]);
      }
    }
    var info = el('div', { class: 'pdp-info' }, [
      p.id === newestId && !soldOut ? el('span', { class: 'pdp-badge', text: 'New arrival' }) : null,
      el('h2', { class: 'pdp-title', id: 'sheetTitle', text: p.name }),
      el('div', { class: 'pdp-price' + (soldOut || unpriced ? ' soon' : '') , text: soldOut ? 'Sold out' : priceText(p) }),
      p.description ? el('p', { class: 'pdp-desc', text: p.description.split(/\n/)[0].slice(0, 220) }) : null,
      el('hr', { class: 'pdp-hr' })
    ].concat(actions));
    open([el('div', { class: 'pdp' }, [gallery(p), info]), tabs(p), related(p)]);
    sheet.classList.add('wide');
  }

  // ---------- bag ----------
  function showBag(note) {
    var lines = bagLines();
    if (!lines.length) {
      open([el('p', { class: 'shop-desc', text: 'Your bag is empty.' }),
        el('button', { class: 'btn btn-outline btn-block', type: 'button', text: 'Keep shopping', onclick: close })], tx('shop_bag', 'Your bag'));
      return;
    }
    var list = el('div', { class: 'bag-lines' });
    lines.forEach(function (l) {
      var p = product(l.product_id);
      var n = el('span', { class: 'qty-n', text: String(l.qty) });
      list.appendChild(el('div', { class: 'bag-line' }, [
        el('span', { class: 'bag-img', style: p.photo_ids.length ? "background-image:url('" + photo(p.photo_ids[0], true) + "')" : '' }),
        el('div', { class: 'bag-txt' }, [
          el('b', { text: p.name }),
          el('small', { text: (l.size ? 'Size ' + l.size + ' · ' : '') + money(p.price_cents) + ' each' }),
          el('div', { class: 'shop-qty small' }, [
            el('button', { type: 'button', 'aria-label': 'One less', text: '−', onclick: function () {
              l.qty -= 1;
              if (l.qty < 1) bag.splice(bag.indexOf(l), 1);
              saveBag(); showBag();
            } }),
            n,
            el('button', { type: 'button', 'aria-label': 'One more', text: '+', onclick: function () { l.qty = Math.min(20, l.qty + 1); saveBag(); showBag(); } })
          ])
        ]),
        el('b', { class: 'bag-sum', text: money(p.price_cents * l.qty) })
      ]));
    });
    open([
      note ? el('p', { class: 'shop-ok' }, [icon('check'), note]) : null,
      list,
      el('div', { class: 'bag-total' }, [el('span', { text: 'Total' }), el('b', { text: money(bagTotal()) })]),
      deliveryNote(),
      el('button', { class: 'btn btn-primary btn-block', type: 'button', text: tx('shop_checkout', 'Checkout'), onclick: openMerch }),
      el('button', { class: 'btn btn-outline btn-block', type: 'button', text: 'Keep shopping', onclick: close })
    ], tx('shop_bag', 'Your bag'));
  }

  // ---------- checkout ----------
  var saved = {};
  try { saved = JSON.parse(localStorage.getItem('rnbBuyer') || '{}') || {}; } catch (e) { saved = {}; }
  // A signed-in buyer's details are kept on their account, so the checkout is
  // already filled in for them (the account wins over this phone's memory).
  R.api('/api/buyer').then(function (d) {
    if (d && d.account) ['name', 'email', 'phone', 'city', 'address'].forEach(function (k) {
      if (d.account[k]) saved[k] = d.account[k];
    });
  }).catch(function () { /* not signed in */ });
  // ---------- checkout: the same popup the tickets use ----------
  // Tapping Pay on an item (or Checkout in the bag) opens the site's shared
  // checkout popup, already filled in with this bag. The order is still saved
  // through the shop's own /api/orders endpoint, and the order-status screen
  // below takes over as soon as the order is placed. Cash on delivery is
  // always offered; without Paynow the buyer can also pay another way.
  // One bag line as the checkout slip shows it: photo, size, how many, what it is.
  function slipLine(p, size, qty) {
    var ids = p.photo_ids || [];
    return { product_id: p.id, size: size, qty: qty, name: p.name, price_cents: p.price_cents || 0,
      photo: ids.length ? R.mediaUrl(ids[0], true) : '', about: p.description || '',
      detail: [size ? 'Size ' + size : '', 'Quantity ' + qty].filter(Boolean).join(' · ') };
  }
  function openMerch() {
    var lines = bagLines();
    if (!lines.length) return;
    close();
    var methods = (shop.methods || []).map(function (m) { return m.id; });
    if (shop.cash) methods.push('cash');
    if (!shop.online) methods.push('manual');
    R.checkout({
      mode: 'merch',
      title: tx('shop_checkout', 'Checkout'),
      items: lines.map(function (l) {
        var p = product(l.product_id);
        return slipLine(p, l.size, l.qty);
      }),
      totalCents: bagTotal(),
      method: shop.methods[0] ? shop.methods[0].id : 'card',
      methods: methods,
      online: shop.online,
      saved: saved,
      onOrder: function (o) {
        try { history.replaceState(null, '', '/shop?order=' + o.ref); } catch (err) { /* old browser */ }
        close();
        showOrder(o);
      }
    });
  }

  // ---------- reserve an item that has no price yet (POA) ----------
  // The same shared checkout the tickets use: the buyer gives their details,
  // nothing is charged now, and the order is saved as a reservation.
  function showReserve(p, size, qty) {
    close();
    R.checkout({
      mode: 'merch',
      reserve: true,
      title: tx('shop_checkout', 'Checkout'),
      priceText: 'POA',
      items: [slipLine(p, size, qty)],
      totalCents: 0,
      methods: [],
      online: false,
      saved: saved,
      onOrder: function (o) {
        try { history.replaceState(null, '', '/shop?order=' + o.ref); } catch (err) { /* ignore */ }
        showReserveDone(o, p, size, qty, o.name || (saved && saved.name) || '');
      }
    });
  }
  function showReserveDone(o, p, size, qty, who) {
    var digits = String(contactPhone).replace(/\D/g, '').replace(/^0/, '263');
    var when = p.name + (size ? ' (size ' + size + ')' : '') + ' × ' + qty;
    var wa = 'https://wa.me/' + digits + '?text=' + encodeURIComponent('Hi! I’ve reserved the ' + when + '. My reservation is ' + o.ref + '. How much is it, and how do I pay?');
    open([
      receipt({
        idLabel: 'RESERVATION', id: o.ref, amountText: 'POA', whenText: stamp(o.created_at),
        photo: (p.photo_ids || []).length ? R.mediaUrl(p.photo_ids[0], true) : '',
        payer: who, payLine: qty + ' × ' + p.name + (size ? ' · ' + size : ''), code: o.ref,
        title: 'Reservation received', sub: 'We’ll confirm the price of the ' + p.name + ' with you on WhatsApp, then send you a payment link.'
      }),
      el('a', { class: 'btn btn-primary btn-block', href: wa, target: '_blank', rel: 'noopener', text: 'Confirm on WhatsApp' }),
      el('button', { class: 'btn btn-outline btn-block', type: 'button', text: 'Back to the shop', onclick: function () { close(); history.replaceState(null, '', '/shop'); } })
    ], 'Reservation received');
  }

  // ---------- order status ----------
  function summary(o) {
    return el('div', { class: 'bag-lines' }, o.items.map(function (i) {
      return el('div', { class: 'order-line' }, [el('span', { text: i.qty + ' × ' + i.name + (i.size ? ' (' + i.size + ')' : '') }), el('b', { text: money(i.price_cents * i.qty) })]);
    }).concat([el('div', { class: 'bag-total' }, [el('span', { text: 'Total' }), el('b', { text: money(o.total_cents) })])]));
  }
  function showOrder(o, tries) {
    tries = tries || 0;
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
    var ref = el('p', { class: 'order-ref', text: 'Order ' + o.ref });
    var nodes;
    if (o.status === 'paid' || o.status === 'sent' || o.status === 'delivered') {
      bag = []; saveBag();
      nodes = [receipt({
        idLabel: 'ORDER ID', id: o.ref, amountText: money(o.total_cents), whenText: stamp(o.created_at),
        payer: o.name, payLine: o.method_name || (o.pay_method === 'manual' ? 'Paid to the shop' : ''), code: o.ref,
        title: 'Thank you!', sub: 'Your payment went through. We’ll deliver within 14 days.'
      }), summary(o),
        el('button', { class: 'btn btn-outline btn-block', type: 'button', text: 'Back to the shop', onclick: function () { close(); history.replaceState(null, '', '/shop'); } })];
      open(nodes, 'Payment received');
      return;
    }
    if (o.status === 'failed' || o.status === 'cancelled') {
      nodes = [el('div', { class: 'order-big bad' }, [icon('alert')]),
        el('p', { class: 'shop-desc', text: (o.error ? o.error + '. ' : '') + 'The payment didn’t go through, so nothing was taken. Your bag is still saved.' }), ref,
        el('button', { class: 'btn btn-primary btn-block', type: 'button', text: 'Try again', onclick: openMerch })];
      open(nodes, 'Payment not completed');
      return;
    }
    if (o.pay_method === 'manual') {
      bag = []; saveBag();
      nodes = [receipt({
        idLabel: 'ORDER ID', id: o.ref, amountText: money(o.total_cents), whenText: stamp(o.created_at),
        payer: o.name, payLine: 'Use ' + o.ref + ' as the reference', code: o.ref,
        title: 'Order received', sub: 'To finish, pay ' + money(o.total_cents) + ' as shown below, using ' + o.ref + ' as the reference.'
      }),
        o.manual ? el('div', { class: 'order-manual', text: o.manual }) : null, summary(o),
        deliveryNote(' after payment.')];
      open(nodes, 'Order received');
      return;
    }
    if (o.cash) {
      bag = []; saveBag();
      nodes = [el('div', { class: 'order-big ok' }, [icon('check')]), el('p', { class: 'shop-desc', text: 'Your order is in. Pay ' + money(o.total_cents) + ' in cash when your order arrives, no payment needed now.' }), ref, summary(o),
        deliveryNote(),
        el('button', { class: 'btn btn-outline btn-block', type: 'button', text: 'Back to the shop', onclick: function () { close(); history.replaceState(null, '', '/shop'); } })];
      open(nodes, 'Order received');
      return;
    }
    // Waiting for the customer to approve the payment.
    if (o.pay_url) {
      open([el('p', { class: 'shop-desc', text: 'Your order is saved. Finish paying ' + money(o.total_cents) + ' with your Visa or Mastercard on the secure payment page.' }),
        el('a', { class: 'btn btn-primary btn-block', href: o.pay_url, text: 'Checkout' }),
        el('p', { class: 'shop-note wait', text: 'This page updates by itself once you’ve paid.' }), ref, summary(o)], 'Finish your payment');
      if (tries < 120) pollTimer = setTimeout(function () {
        R.api('/api/orders/' + o.ref).then(function (n) { showOrder(n, tries + 1); }, function () { showOrder(o, tries + 1); });
      }, 5000);
      return;
    }
    if (o.pay_method === 'innbucks' && o.auth_code) {
      var code = o.auth_code;
      nodes = [el('p', { class: 'shop-desc', text: 'Open InnBucks and approve the payment of ' + money(o.total_cents) + ' with this code:' }),
        el('div', { class: 'order-code', text: code }),
        o.auth_expires ? el('p', { class: 'shop-note', text: 'Use it before ' + o.auth_expires + '.' }) : null,
        el('a', { class: 'btn btn-primary btn-block', href: 'com.innbucks.customer://purchase?paymentToken=' + encodeURIComponent(code), text: 'Open InnBucks' }),
        el('button', { class: 'btn btn-outline btn-block', type: 'button', text: 'Copy the code', onclick: function (e) {
          var b = e.currentTarget;
          if (navigator.clipboard) navigator.clipboard.writeText(code).then(function () { b.textContent = 'Copied'; });
        } })];
    } else {
      nodes = [el('div', { class: 'order-spin', 'aria-hidden': 'true' }),
        el('p', { class: 'shop-desc', text: 'Check your phone' + (o.pay_phone ? ' (' + o.pay_phone + ')' : '') + ': enter your ' + (o.method_name || 'mobile money') + ' PIN to pay ' + money(o.total_cents) + '.' }),
        el('p', { class: 'shop-note', text: 'No prompt after a minute? Check the number and your balance, then try again.' }),
        el('button', { class: 'btn btn-outline btn-block', type: 'button', text: 'Change number or payment method', onclick: openMerch })];
    }
    nodes.push(el('p', { class: 'shop-note wait', text: 'This page updates by itself once you’ve paid.' }), ref, summary(o));
    open(nodes, 'Approve the payment');
    // Check every 5 seconds for 10 minutes.
    if (tries < 120) {
      pollTimer = setTimeout(function () {
        R.api('/api/orders/' + o.ref).then(function (n) { showOrder(n, tries + 1); }, function () { showOrder(o, tries + 1); });
      }, 5000);
    }
  }

  // ---------- start ----------
  R.api('/api/shop').then(function (d) {
    shop = d;
    if (d.banner && d.banner.length) document.getElementById('shopBanner').style.backgroundImage = "url('" + R.mediaUrl(d.banner[0]) + "')";
    var recent = shop.products.filter(function (p) { return p.in_stock !== false; }).sort(function (a, b) { return b.id - a.id; })[0];
    newestId = recent ? recent.id : null;
    sortSel.value = state.sort;
    renderFeature();
    render();
    updateFab();
    var ref = new URLSearchParams(location.search).get('order');
    if (ref && /^RDL[0-9A-F]{8,64}$/.test(ref)) R.api('/api/orders/' + ref).then(function (o) { showOrder(o); }).catch(function () { /* unknown order */ });
    var item = new URLSearchParams(location.search).get('item');
    if (item) { var p = product(parseInt(item, 10)); if (p) showItem(p); }
  }).catch(function () {
    grid.textContent = '';
    grid.appendChild(el('p', { class: 'status-msg', text: 'The shop couldn’t load. Please refresh the page.' }));
  });
})();
