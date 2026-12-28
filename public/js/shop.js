/* Merch shop: items, bag, checkout and payment status (see shop.js on the server). */
(function () {
  'use strict';
  var R = window.RNB, el = R.el, t = R.t;
  var grid = document.getElementById('shopGrid');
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
  function enquireUrl(p, size) {
    var digits = String(contactPhone).replace(/\D/g, '').replace(/^0/, '263');
    return 'https://wa.me/' + digits + '?text=' + encodeURIComponent("Hi! I'm interested in the " + p.name + (size ? ' (size ' + size + ')' : '') + ' from your merch shop. When will it be available, and how much is it?');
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
    fab.hidden = n === 0 || !!cur;
    fabText.textContent = tx('shop_bag', 'Your bag') + ' · ' + n + ' · ' + money(bagTotal());
    var pill = document.getElementById('bagPillText');
    if (pill) pill.textContent = tx('shop_bag', 'Your bag') + ' · ' + n + (n ? ' · ' + money(bagTotal()) : '');
  }
  fab.addEventListener('click', showBag);

  // ---------- sheet ----------
  var cur = null;
  function page() {
    if (!cur) { cur = R.page(function () { cur = null; updateFab(); }); fab.hidden = true; }
    return cur;
  }
  function open(nodes, title) {
    if (!page()) return;
    var v = cur.view('pk-done'); cur.back = null;
    if (title) v.appendChild(el('h2', { class: 'pk-title', text: title }));
    nodes.forEach(function (n) { if (n) v.appendChild(n); });
  }
  function close() { if (cur) cur.close(); }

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

  // The same cards as the shop itself.
  function related(p) {
    var list = shop.products.filter(function (x) { return x.id !== p.id && x.in_stock !== false; }).slice(0, 4);
    if (!list.length) return null;
    return el('div', { class: 'pk-rel' }, [el('h3', { class: 'pk-sub', text: 'You may also like' }),
      el('div', { class: 'shop-grid' }, list.map(function (x) { return R.merchCard(x, { newest: newestId, delivery: tx('shop_delivery_short', '14 days'), onOpen: showItem }); }))]);
  }
  // One item, on the ticket page (common.js openItem).
  function showItem(p) {
    if (!page()) return;
    R.item(cur, {
      product: p, photo: photo, more: related(p), ask: function (size) { return enquireUrl(p, size); },
      bag: function (size, qty) {
        var same = bag.filter(function (l) { return l.product_id === p.id && l.size === size; })[0];
        if (same) same.qty = Math.min(20, same.qty + qty); else bag.push({ product_id: p.id, size: size, qty: qty });
        saveBag(); showBag(p.name + (size ? ' (' + size + ')' : '') + ' added.');
      },
      checkout: function (size, qty) { openMerch({ product: p, size: size, qty: qty }); }
    });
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
      el('button', { class: 'pk-go', type: 'button', text: 'Checkout · ' + money(bagTotal()), onclick: function () { openMerch(); } }),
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
  // ---------- checkout: the same page the tickets use (common.js pkDetails) ----------
  function openMerch(line) {
    var lines = line && line.product ? [line] : bagLines().map(function (l) { return { product: product(l.product_id), size: l.size, qty: l.qty }; });
    if (!lines.length) return;
    var wait = lines.some(function (l) { return !priced(l.product); }), one = lines.length === 1 ? lines[0] : null;
    var cents = lines.reduce(function (n, l) { return n + (l.product.price_cents || 0) * l.qty; }, 0);
    page();
    R.details(cur, {
      url: '/api/orders', action: 'checkout', delivery: true, wait: wait, cents: cents, total: wait ? 'Price on request' : money(cents), saved: saved,
      back: function () { if (line && line.product) showItem(line.product); else showBag(); },
      slip: { photo: one && one.product.photo_ids.length ? photo(one.product.photo_ids[0], true) : '', title: one ? one.product.name : lines.length + ' items',
        sub: one ? [one.size ? 'Size ' + one.size : '', 'Quantity ' + one.qty].filter(Boolean).join(' · ') : 'Official R&B Dancehall Lovers merch',
        idLabel: 'Merch', id: lines.map(function (l) { return l.product.name + ' × ' + l.qty; }).join(', '), amountText: wait ? 'Price on request' : money(cents), code: 'RNB' },
      body: function (d) {
        return Object.assign(d, { reserve: wait || undefined, items: lines.map(function (l) { return { product_id: l.product.id, size: l.size, qty: l.qty }; }) });
      },
      done: function (o) {
        ['name', 'phone', 'email', 'city', 'address'].forEach(function (k) { saved[k] = o[k] || saved[k]; });
        if (!(line && line.product)) { bag = []; saveBag(); }
        try { history.replaceState(null, '', '/shop?order=' + o.ref); } catch (err) { /* old browser */ }
        showOrder(o);
      }
    });
  }

  // ---------- order status ----------
  function done() { close(); history.replaceState(null, '', '/shop'); }
  function summary(o) {
    return el('div', { class: 'bag-lines' }, o.items.map(function (i) {
      return el('div', { class: 'order-line' }, [el('span', { text: i.qty + ' × ' + i.name + (i.size ? ' (' + i.size + ')' : '') }), el('b', { text: i.price_cents ? money(i.price_cents * i.qty) : 'Price on request' })]);
    }).concat(o.total_cents ? [el('div', { class: 'bag-total' }, [el('span', { text: 'Total' }), el('b', { text: money(o.total_cents) })])] : []));
  }
  function showOrder(o) {
    if (!page()) return;
    var total = o.total_cents ? money(o.total_cents) : 'Price on request';
    var bought = shop.products.filter(function (p) { return p.name === o.items[0].name && p.photo_ids.length; })[0];
    var slip = { photo: bought ? photo(bought.photo_ids[0], true) : '', title: o.items.length === 1 ? o.items[0].name : o.items.length + ' items', sub: 'Delivered in 14 days', idLabel: 'Order', id: o.ref, amountText: total, whenText: stamp(o.created_at), payer: o.name, code: o.ref };
    if (['paid', 'sent', 'delivered'].indexOf(o.status) !== -1) {
      open([el('span', { class: 'pk-tickmark' }, [R.pkIcon('check')]), el('h2', { class: 'pk-title', text: 'Thank you' }), el('p', { class: 'pk-text', text: 'Payment confirmed, ' + total + '. We deliver within 14 days.' }),
        o.test ? el('p', { class: 'pk-test', text: 'Practice order. Nothing will be sent.' }) : null,
        receipt(Object.assign(slip, { payLine: o.method_name })), summary(o),
        el('button', { class: 'btn btn-outline btn-block', type: 'button', text: 'Back to the shop', onclick: done })]);
      return;
    }
    if (o.status === 'failed' || o.status === 'cancelled') return R.failed(cur, o, function () { showBag(); });
    R.waiting(cur, {
      title: 'Order received', every: o.pay_url ? 5000 : 15000, slip: Object.assign(slip, { payLine: o.reserve ? 'Waiting for the price' : 'Waiting for payment' }),
      text: o.reserve ? 'Your order is saved. We contact you on your number with the price, then you pay by card.'
        : o.pay_url ? 'Your order is saved. Finish paying with your Visa or Mastercard and this page updates by itself.'
          : 'Your order is saved. We contact you on your number to take the card payment, then this page shows it as paid.' + (o.manual ? '\n' + o.manual : ''),
      pay: o.pay_url ? el('a', { class: 'pk-go', href: o.pay_url, text: 'Checkout · ' + total }) : null,
      poll: '/api/orders/' + o.ref, changed: function (n) { return n.status !== 'pending' || n.total_cents !== o.total_cents; }, update: showOrder
    });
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
