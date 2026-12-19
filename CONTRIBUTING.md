# Contributing

Thanks for working on RnB Dancehall Lovers. This repository is proprietary (see [LICENSE](LICENSE));
contributions are limited to authorised team members and contractors.

## Ground rules

- **No secrets in the repository.** Keys, connection strings and passwords live in Cloudflare variables
  and secrets (or a local `.dev.vars`, which is git-ignored). See [.dev.vars.example](.dev.vars.example).
- **No framework or build step for the front end.** It is hand-written HTML/CSS/vanilla JS on purpose —
  keep it dependency-free.
- **Server-side truth.** Prices, stock, permissions and payment state are decided on the server. The
  browser is never trusted for money or access.
- **No hard-coded content.** Fixed website strings are managed from the admin panel (`content.js`).

## Branching

| Branch | Use |
| --- | --- |
| `cloudflare` | Production. Cloudflare Workers Builds deploys this branch on every push. |
| `main` | Historical. Kept only as the repository's former default. |
| `feature/*` / `fix/*` | Short-lived work branches, merged into `cloudflare` via pull request. |

Do not push directly to `cloudflare` for anything larger than a trivial, reviewed fix.

## Making a change

1. Branch from `cloudflare`: `git checkout -b feature/short-description`.
2. Keep the change focused; match the surrounding style and the existing plain-English comment style.
3. Escape user-supplied text: build UI with `textContent`, never `innerHTML` with typed data. Pages must
   not contain inline scripts or `on…=` attributes (the CSP blocks them and a test checks for them).
4. Run the tests: `npm test`.
5. Bump the `?v=` cache-buster on any CSS/JS you change, so Cloudflare's immutable cache is bypassed.
6. Open a pull request into `cloudflare` using the template, and fill in what changed and how it was tested.

## Commit messages

Use a short imperative subject line describing the "why", for example:

```
Fix welcome video opening on every admin login
Add legal & compliance document register
```

## Security

Do not open a public issue for a vulnerability. Report it privately (see `/.well-known/security.txt`),
and never test against the live payment flow.
