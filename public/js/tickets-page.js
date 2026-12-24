/* /tickets — the unlisted "sold out on Megaticket" page. Lists upcoming
   events that sell tickets on this site; each card's Buy tickets button opens
   the same checkout as everywhere else. */
(function () {
  'use strict';
  var R = window.RNB;
  var list = document.getElementById('tkEvents');
  if (!R || !list) return;

  R.api('/api/events').then(function (d) {
    var evs = (d.upcoming || []).filter(function (e) { return e.ticket_price_cents > 0; });
    list.textContent = '';
    if (!evs.length) {
      list.appendChild(R.el('div', { class: 'empty-state', style: 'grid-column:1/-1;margin-top:0' }, [
        R.el('b', { text: 'No events on sale here right now' }),
        R.el('p', { text: 'Check the events page — when tickets for an event are sold here instead of Megaticket, they will appear here.' })
      ]));
      return;
    }
    evs.forEach(function (ev) { list.appendChild(R.eventCard(ev)); });
  }, function () {
    list.textContent = '';
    list.appendChild(R.el('p', { class: 'status-msg', text: 'Could not load events just now. Please refresh.' }));
  });
})();
