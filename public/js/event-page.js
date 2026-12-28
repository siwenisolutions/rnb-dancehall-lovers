/* One event page (/events/:id): details, ticket buttons and photos. */
(function () {
  'use strict';
  var R = window.RNB, el = R.el;
  var detail = document.getElementById('detail');
  var id = location.pathname.split('/').filter(Boolean)[1];
  var ev = null;            // the event being shown

  R.api('/api/events/' + encodeURIComponent(id)).then(function (data) {
    ev = data.event;
    ev.tiers = data.tiers; // ticket types, so "Pay" shows the real amount
    document.title = ev.title + ' · ' + R.t('site_name');
    var poster = R.flyerStrip(ev, false);
    var btns = ev.is_upcoming ? R.eventButtons(ev, '', R.t('event_ticket_btn')) : [];
    detail.textContent = '';
    detail.appendChild(el('div', { class: 'event-detail' }, [
      poster,
      el('div', null, [
        el('span', { class: 'tag ' + (ev.is_upcoming ? 'up' : 'past'), text: ev.is_upcoming ? R.t('event_tag_upcoming') : R.t('event_tag_past') }),
        el('h1', { class: 'display', text: ev.title }),
        el('div', { class: 'when', text: R.fmtLong(ev.starts_at) }),
        ev.venue ? el('div', { class: 'venue', text: ev.venue }) : null,
        ev.description ? el('div', { class: 'desc', text: ev.description }) : null,
        btns.length ? el('div', { class: 'event-btns' }, btns) : null
      ])
    ]));
    if (ev.is_upcoming) R.ticketIntent(R.ticketInfo(ev));
    if (data.photos.length) {
      var grid = document.getElementById('grid');
      data.photos.forEach(function (p, i) { grid.appendChild(R.galleryItem(data.photos, i)); });
      document.getElementById('photoCount').textContent = data.photos.length + (data.photos.length === 1 ? ' photo' : ' photos');
      document.getElementById('photosSection').hidden = false;
    }
  }).catch(function () {
    if (detail.querySelector('.event-detail')) { detail.firstElementChild.classList.remove('ssr'); return; } // the server already put the event in the page
    detail.textContent = '';
    detail.appendChild(el('div', { class: 'empty-state' }, [
      el('b', { text: 'This event has finished' }), 'See what is coming up next, or the photos in the gallery. ',
      el('a', { href: '/events', text: 'Upcoming events', style: 'text-decoration:underline;' }), ' · ',
      el('a', { href: '/gallery', text: 'Gallery', style: 'text-decoration:underline;' })
    ]));
  });

})();
