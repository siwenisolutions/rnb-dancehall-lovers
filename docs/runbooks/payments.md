# Runbook — payments (Paynow)

Implementation: `shop.js` (orders + Paynow), `security.js` (hash checks, rate limits). This covers the
shop today and is the reference for the upcoming on-site **ticketing** payments.

## Configuration

Paynow credentials can be set **either** way:

- Worker secrets: `PAYNOW_INTEGRATION_ID`, `PAYNOW_INTEGRATION_KEY`, `PAYNOW_AUTH_EMAIL`; or
- the admin panel, where the integration key is stored **encrypted** (AES-256-GCM, key derived from
  `SESSION_SECRET`) and is never sent back to the browser.

> Changing `SESSION_SECRET` **invalidates the stored key** — it must be re-entered.

Supported methods: EcoCash, OneMoney, InnBucks, card.

## The rules that must never be broken

1. **Prices, stock and sizes come from the database**, never the browser.
2. **An order is marked paid only by a hash-checked Paynow message** for at least the order total.
3. **A browser return never marks an order paid.**
4. A **paid order never reverts** to pending/cancelled; repeated callbacks change nothing.
5. The Paynow callback path **`/api/paynow/result` must stay exempt** from Cloudflare rules, rate limiting
   and managed rules — it is a server-to-server call.
6. Paynow's **status updates are saved before the HTTP response is sent** (work after the response can be
   cut off on Workers).

## Order lifecycle

```
created → pending ──(verified Paynow callback, amount ok)──► paid
              │
              ├─(customer cancels / expiry)──► cancelled
              └─(refund)──► refunded
```

## Endpoints

| Route | Purpose |
| --- | --- |
| `POST /api/orders` | Create an order (rate limited: 5/min, 15/hour) |
| `/api/paynow/result` | Paynow server callback (hash-verified, exempt from edge rules) |
| Order status lookup | Public order page / status check (rate limited 60/min) |

## Test plan (run before go-live)

With **Paynow test credentials**, verify each of:

- [ ] Successful payment → order becomes `paid`.
- [ ] Failed payment → order stays payable / shows failure.
- [ ] Cancelled payment → order not marked paid.
- [ ] **Repeated** callback → no double effect, no state change.
- [ ] **Short payment** (under the total) → not marked paid (logged).
- [ ] **Bad hash** → rejected and logged.
- [ ] Browser return without a callback → not marked paid.

Keep test and live keys separate.

## Ticketing (when it goes live)

The current event "Pay Now" opens an on-site paywall that captures buyer details and then hands over to
WhatsApp for confirmation — it never claims a payment succeeded. Before real ticket sales:

- [ ] Rework the paywall into a full order + payment flow using the same verified-callback rules above.
- [ ] **Sign tickets on the server** (never with a key that ships to the browser).
- [ ] Check each ticket against the database at the door and admit it **once** (duplicate-entry prevention).
- [ ] Handle refunds/voiding so an old downloaded PDF can never be reused.

## Monitoring

Security logs are one JSON line per event in **Cloudflare Workers Logs** (Worker → Observability); filter
on `security`. Watch for: bad Paynow hashes, short payments, and spikes in failed login/order attempts.
