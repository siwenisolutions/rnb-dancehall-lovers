/* Events page: upcoming events list. */
(function () {
  'use strict';
  var R = window.RNB, el = R.el;
  var sections = { upcoming: document.getElementById('upcoming') };
  var buttons = document.querySelectorAll('[data-tab]');

  function show(tab) {
    if (!sections[tab]) tab = 'upcoming';
    Object.keys(sections).forEach(function (k) { sections[k].hidden = k !== tab; });
    buttons.forEach(function (b) { b.setAttribute('aria-pressed', b.dataset.tab === tab ? 'true' : 'false'); });
  }
  buttons.forEach(function (b) {
    b.addEventListener('click', function () { history.replaceState(null, '', '#' + b.dataset.tab); show(b.dataset.tab); });
  });
  show(location.hash.slice(1));
  window.addEventListener('hashchange', function () { show(location.hash.slice(1)); });

  function fill(list, events, emptyText) {
    list.textContent = '';
    if (!events.length) {
      list.appendChild(el('div', { class: 'empty-state', style: 'grid-column:1/-1; margin-top:0;' }, [el('b', { text: emptyText })]));
      return;
    }
    events.forEach(function (ev) { list.appendChild(R.eventCard(ev)); });
  }

  // ---------- Event calendar: a horizontal carousel of month sheets ----------
  var TZ = 'Africa/Harare';
  function dayKey(iso) {
    var p = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
    return p; // 2026-12-31
  }
  function renderCalendar(events) {
    var box = document.getElementById('cal'), section = document.getElementById('calendar');
    if (!box || !events.length) return;
    section.hidden = false;
    var names = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    var byDay = {};
    events.forEach(function (ev) { (byDay[dayKey(ev.starts_at)] = byDay[dayKey(ev.starts_at)] || []).push(ev); });
    var todayKey = dayKey(new Date().toISOString());
    var firstIdx = +todayKey.slice(0, 4) * 12 + (+todayKey.slice(5, 7) - 1);
    // The carousel starts on this month and runs to the last month that has an
    // event, always showing at least six months so it never looks empty.
    var lastIdx = firstIdx + 5;
    events.forEach(function (ev) {
      var k = dayKey(ev.starts_at);
      var idx = +k.slice(0, 4) * 12 + (+k.slice(5, 7) - 1);
      if (idx > lastIdx) lastIdx = idx;
    });
    var firstYear = Math.floor(firstIdx / 12);
    box.textContent = '';
    box.className = 'cal cal-year';
    var prev = el('button', { class: 'cal-nav', type: 'button', 'aria-label': 'Earlier months', text: '\u2039' });
    var next = el('button', { class: 'cal-nav', type: 'button', 'aria-label': 'Later months', text: '\u203a' });
    box.appendChild(el('div', { class: 'cal-bar' }, [
      el('span', { class: 'cal-year-title', text: String(firstYear) }),
      el('div', { class: 'cal-arrows' }, [prev, next])
    ]));
    var track = el('div', { class: 'cal-months' });
    for (var idx = firstIdx; idx <= lastIdx; idx++) track.appendChild(month(Math.floor(idx / 12), idx % 12));
    box.appendChild(track);
    function step(n) {
      var card = track.firstChild;
      var w = card ? card.getBoundingClientRect().width + 16 : 336;
      track.scrollBy({ left: n * w, behavior: 'smooth' });
    }
    prev.addEventListener('click', function () { step(-1); });
    next.addEventListener('click', function () { step(1); });
    function month(y, m) {
      var card = el('div', { class: 'cal-month' });
      var heading = names[m] + (y !== firstYear ? ' ' + y : '');
      card.appendChild(el('div', { class: 'cal-head' }, [el('b', { class: 'cal-title' + (todayKey.slice(0, 7) === y + '-' + String(m + 1).padStart(2, '0') ? ' now' : ''), text: heading })]));
      var grid = el('div', { class: 'cal-grid', role: 'grid' });
      ['S', 'M', 'T', 'W', 'T', 'F', 'S'].forEach(function (d) { grid.appendChild(el('span', { class: 'cal-dow', text: d })); });
      var lead = new Date(Date.UTC(y, m, 1)).getUTCDay(), days = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
      for (var i = 0; i < lead; i++) grid.appendChild(el('span', { class: 'cal-day empty' }));
      for (var d = 1; d <= days; d++) {
        var key = y + '-' + String(m + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0'), list = byDay[key];
        var cls = 'cal-day' + (list ? ' has' : '') + (key === todayKey ? ' today' : '');
        if (list) {
          var a = el('a', { class: cls, href: '/events/' + list[0].id, title: list.map(function (e) { return e.title; }).join(', ') }, [el('span', { text: String(d) }), el('i', { 'aria-hidden': 'true' })]);
          a.setAttribute('aria-label', d + ' ' + names[m] + ': ' + list.map(function (e) { return e.title; }).join(', '));
          grid.appendChild(a);
        } else grid.appendChild(el('span', { class: cls }, [el('span', { text: String(d) })]));
      }
      card.appendChild(grid);
      var inMonth = events.filter(function (ev) { var k = dayKey(ev.starts_at).split('-'); return +k[0] === y && +k[1] - 1 === m; });
      if (inMonth.length) card.appendChild(el('ul', { class: 'cal-list' }, inMonth.map(function (ev) {
        return el('li', {}, [el('a', { href: '/events/' + ev.id }, [el('b', { text: R.fmtDay(ev.starts_at) + ' ' + R.fmtMonth(ev.starts_at) }), ' ' + ev.title + (ev.venue ? ' · ' + ev.venue : '')])]);
      })));
      return card;
    }
  }

  R.api('/api/events').then(function (data) {
    fill(document.getElementById('upcomingList'), data.upcoming, R.t('events_empty_upcoming'));
    renderCalendar(data.upcoming);
  }).catch(function () {
    // Keep the list the server put in the page; only say so if there's none.
    ['upcomingList'].forEach(function (id) {
      var list = document.getElementById(id);
      if (!list.querySelector('.event-card')) list.textContent = 'Could not load events. Please refresh the page.';
    });
  });
})();
