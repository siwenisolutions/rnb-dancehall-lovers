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

  // ---------- calendar: every day an upcoming event is on ----------
  var TZ = 'Africa/Harare';
  function dayKey(iso) {
    var p = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
    return p; // 2026-12-31
  }
  function renderCalendar(events) {
    var box = document.getElementById('cal'), section = document.getElementById('calendar');
    if (!box || !events.length) return;
    section.hidden = false;
    var byDay = {};
    events.forEach(function (ev) { (byDay[dayKey(ev.starts_at)] = byDay[dayKey(ev.starts_at)] || []).push(ev); });
    var names = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    var todayKey = dayKey(new Date().toISOString());
    // Every month of the year on one page, December at the top and January at the bottom.
    // A year that has events (or the current year) is shown in full; newer years sit above older ones.
    var years = {}; years[+todayKey.slice(0, 4)] = 1;
    events.forEach(function (ev) { years[+dayKey(ev.starts_at).slice(0, 4)] = 1; });
    var yearList = Object.keys(years).map(Number).sort(function (a, b) { return b - a; });
    box.textContent = '';
    box.className = 'cal cal-year';
    yearList.forEach(function (y) {
      box.appendChild(el('h3', { class: 'cal-year-title', text: String(y) }));
      var wrap = el('div', { class: 'cal-months' });
      for (var m = 11; m >= 0; m--) wrap.appendChild(month(y, m));
      box.appendChild(wrap);
    });
    function month(y, m) {
      var card = el('div', { class: 'cal-month' });
      card.appendChild(el('div', { class: 'cal-head' }, [el('b', { class: 'cal-title' + (todayKey.slice(0, 7) === y + '-' + String(m + 1).padStart(2, '0') ? ' now' : ''), text: names[m] })]));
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
