# AGENTS.md

This file gives coding agents fast context for working in this repository.

## Project summary

Email-to-RSS is a Cloudflare Worker that ingests newsletters from ForwardEmail and exposes them as RSS feeds.

Core goals:

- Self-hosted and private
- Free-tier-friendly (Cloudflare + ForwardEmail)
- Minimal operational overhead

## Runtime and stack

- Runtime: Cloudflare Workers
- Framework: Hono (`src/index.ts` + `src/routes/*`)
- Storage: Cloudflare KV (`EMAIL_STORAGE` binding)
- Typescript + Vitest for development/testing

## Important files

- `setup.sh`: bootstraps local setup, KV namespaces, secrets, and local Wrangler config
- `wrangler-example.toml`: template used by setup
- `src/index.ts`: app boot + inbound IP allowlist middleware
- `src/routes/inbound.ts`: email ingestion endpoint
- `src/utils/email-parser.ts`: turns a ForwardEmail payload into a stored email
- `src/utils/email-content.ts`: turns an email body into safe HTML
- `src/utils/feed-address.ts`: builds a feed's addresses and checks the key in a request
- `src/utils/storage.ts`: stores an email and lists it in the feed metadata
- `src/routes/rss.ts`: RSS rendering endpoint
- `src/routes/admin.ts`: admin UI and feed/email management
- `src/test/setup.ts`: test runtime mocks (KV + Cache + HTMLRewriter)
- `src/test/emails.ts`: builds made-up emails, and reads a feed with a strict XML parser

## KV data model

Current keys used by routes:

- `feeds:list` -> `{ feeds: Array<{ id, title }> }`
- `feeds:list.feeds[].description` -> optional description (older data may omit it)
- `feed:<feedId>:config` -> feed config object
- `feed:<feedId>:config.allowed_senders` -> optional sender allowlist (email or domain)
- `feed:<feedId>:config.feed_key` -> the random key in the feed's address (`src/utils/feed-address.ts`). A feed without one answers 404.
- `feed:<feedId>:metadata` -> `{ emails: Array<{ key, subject, receivedAt }> }`
- `feed:<feedId>:<emailId>` -> stored email body/metadata. `emailId` is a hash of the email, and is also its RSS guid.
- `feed:<feedId>:<timestamp>` and `feed:<feedId>:email:<timestamp>` -> emails stored before IDs existed

Notes:

- Changing how a guid is made shows every stored email as unread again. Emails without an `id` keep the older formula in `src/utils/feed-generator.ts`.
- The metadata has no locking, so `storeEmail` lists the feed's keys and restores entries that concurrent writes dropped. It skips emails stored before IDs existed, because a backlog of them would push the current items out of the feed.
- Keep route behavior and key schema consistent when refactoring.

## Setup/deploy workflow

1. `npx wrangler login`
2. `bash setup.sh`
3. Configure ForwardEmail DNS records in Cloudflare
4. `npm run deploy` for the first deploy; after that, CI deploys every push to `main` (`.github/workflows/ci.yml`)

`setup.sh` assumes Wrangler v4 command syntax (`wrangler kv namespace ...`).

## Development workflow

- Install: `npm ci`
- Test: `npm test`
- Build (dry-run deploy bundle): `npm run build`
- Dev server: `npm run dev`

## Testing notes

- Tests run in Node environment (`vitest.config.ts`), not DOM.
- Build test emails with `src/test/emails.ts`, which parses them with the library and options that ForwardEmail uses. Use no real mail.
- Hono test requests pass env as the 3rd arg: `app.request(path, init, env)`.
- Some tests intentionally hit validation errors; stderr logs are expected.

## Security assumptions

- Inbound endpoint only accepts requests from ForwardEmail source IPs.
- Email HTML is untrusted. `src/utils/email-content.ts` cleans it once on arrival, and the pages that show it are sandboxed.
- The free plan allows 10 ms of CPU per request, so avoid an HTMLRewriter callback for every element.
- Admin access uses a signed cookie gate and password stored in Worker secret (`ADMIN_PASSWORD`).
- Admin pages set `Cache-Control: no-store`.
- Prefer setting `allowed_senders` on legitimate feeds to reduce inbound spam.
- Do not hardcode credentials or domain-specific secrets into tracked files.

## Spam cleanup workflow

- To delete one feed, use its **Delete** button on the dashboard (`/admin`). The search box narrows the list.
- To delete many emails of one feed, open the feed's **Emails** page and use search + checkbox selection.
- **Select Results** selects all rows currently shown by the search filter; **Clear Selection** unselects everything.
- Table columns on that page are resizable and sortable; widths persist per-browser via localStorage.
- Bulk deletes are performed asynchronously (batched requests) so the UI stays responsive.
- Deleting a feed removes every `feed:<feedId>:` key in the request. It stays in `feeds:list` until all are gone, so a second delete continues one that hit a KV limit.
- Avoid wildcard deletion; prefer search + small batches to reduce risk of deleting legitimate feeds.

## Cloudflare/Wrangler conventions

- `wrangler.toml` is generated locally from `wrangler-example.toml`.
- Keep `compatibility_date` current on meaningful runtime upgrades.
- Prefer explicit `--env production` for deploy/secret commands.

## If you change behavior

Update all of the following together:

- `README.md`
- `setup.sh` (if setup/deploy assumptions changed)
- tests under `src/routes/*.test.ts` and `src/test/setup.ts`
