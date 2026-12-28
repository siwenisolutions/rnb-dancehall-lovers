'use strict';
// SQL: how many ticket codes package `t` can still sell. `stock` counts packages
// (a Lovers Package lets two people in, so it uses two codes); empty = no limit.
exports.TIER_LEFT = `(CASE WHEN t.stock IS NULL THEN 100000 ELSE GREATEST(0, t.stock * t.qty -
  (SELECT count(*)::int FROM tickets k WHERE k.tier_id = t.id AND k.status IN ('reserved', 'sold', 'used'))) END)`;

// SQL: which release phase event `e` is in. Nobody picks it: the time between the day
// tickets went on sale (tickets_from) and the event is split into three equal parts.
exports.PHASE_NOW = `LEAST(3, GREATEST(1, 1 + floor(3 * EXTRACT(EPOCH FROM now() - COALESCE(e.tickets_from, e.created_at))
  / GREATEST(1, EXTRACT(EPOCH FROM e.starts_at - COALESCE(e.tickets_from, e.created_at))))))::int`;
