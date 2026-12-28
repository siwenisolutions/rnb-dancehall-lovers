'use strict';
// SQL: how many ticket codes package `t` can still sell. `stock` counts packages
// (a Lovers Package lets two people in, so it uses two codes); empty = no limit.
exports.TIER_LEFT = `(CASE WHEN t.stock IS NULL THEN 100000 ELSE GREATEST(0, t.stock * t.qty -
  (SELECT count(*)::int FROM tickets k WHERE k.tier_id = t.id AND k.status IN ('reserved', 'sold', 'used'))) END)`;
