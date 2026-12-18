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

  R.api('/api/events').then(function (data) {
    fill(document.getElementById('upcomingList'), data.upcoming, R.t('events_empty_upcoming'));
  }).catch(function () {
    // Keep the list the server put in the page; only say so if there's none.
    ['upcomingList'].forEach(function (id) {
      var list = document.getElementById(id);
      if (!list.querySelector('.event-card')) list.textContent = 'Could not load events. Please refresh the page.';
    });
  });
})();
