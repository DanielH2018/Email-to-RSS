# Email-to-RSS

Convert email newsletters into a private RSS feed using Cloudflare Workers + ForwardEmail.

This project is self-hosted, uses your own domain, and keeps your data in your own Cloudflare account.

## Why this exists

Many newsletters only support email delivery. RSS readers offer a better reading experience, but getting email-only newsletters into RSS usually means relying on shared third-party infrastructure.

Email-to-RSS keeps the same workflow while avoiding shared domains and shared data stores.

## Features

- One-click feed creation from an admin dashboard
- Bulk feed/email deletion from the admin dashboard (safe checkbox-based flow)
- Deleting a feed also deletes its stored emails
- Inline double-confirm delete interactions with toast feedback in the admin dashboard
- Resizable + sortable table columns in the admin dashboard (Table view)
- Unique newsletter addresses per feed (for example `apple.mountain.42@yourdomain.com`)
- ForwardEmail webhook ingestion with source-IP verification
- Optional per-feed sender allowlist (`email@domain.com`, `domain.com` or `@domain.com`; a domain does not cover its subdomains)
- RSS generation on demand, at an address with a random key (`/rss/:feedId?k=<key>`)
- Cloudflare KV storage for feed config + email metadata/content
- Password-protected admin UI
- Fully self-hosted on your Cloudflare account

## Architecture

1. ForwardEmail forwards inbound messages to `https://yourdomain.com/api/inbound`.
2. The Worker validates the request source against the IPv4 and IPv6 addresses of the ForwardEmail MX servers.
3. The Worker parses the email and stores it in KV for every feed among its recipients.
4. `https://yourdomain.com/rss/:feedId?k=<key>` renders RSS from stored items.
5. `/admin` provides feed management and email deletion.

Main routes:

- `src/routes/inbound.ts`: webhook ingestion
- `src/routes/rss.ts`: RSS rendering
- `src/routes/admin.ts`: admin UI + feed CRUD

## Requirements

- Node.js 20+
- A Cloudflare account
- A domain managed in Cloudflare DNS
- A ForwardEmail account

## Setup

1. Clone this repository.
2. Authenticate Wrangler:
   ```bash
   npx wrangler login
   ```
3. Run setup:
   ```bash
   bash setup.sh
   ```

`setup.sh` will:

- install npm dependencies
- verify Cloudflare auth (`wrangler whoami`)
- create KV namespaces (`EMAIL_STORAGE` + preview)
- set the `ADMIN_PASSWORD` secret in `production`
- generate `wrangler.toml` from `wrangler-example.toml`
- stamp `compatibility_date` to the current date

4. Configure ForwardEmail DNS records in Cloudflare:

| Type | Name | Content                                                        | Notes                   |
| ---- | ---- | -------------------------------------------------------------- | ----------------------- |
| MX   | @    | `mx1.forwardemail.net`                                         | Priority `10`, DNS only |
| MX   | @    | `mx2.forwardemail.net`                                         | Priority `10`, DNS only |
| TXT  | @    | `"forward-email=https://yourdomain.com/api/inbound?raw=false"` | webhook target          |
| TXT  | @    | `"v=spf1 include:spf.forwardemail.net -all"`                   | SPF                     |

The Worker does not use the raw copy of each email, and `raw=false` leaves it out of the request. Attachments cost the most: an email with a 1 MB PDF takes about 26 ms of CPU, and the free Workers plan allows 10 ms. If your newsletters carry large attachments, use `?raw=false&attachments=false` instead. Feeds then lose embedded images and no longer name the attachments that were left out.

5. Deploy:

   ```bash
   npm run deploy
   ```

   After the first deploy, CI deploys every push to `main` (see [Continuous deployment](#continuous-deployment)).

6. Open `https://yourdomain.com/admin` and sign in.

## Development

```bash
npm ci
npm run dev
npm test
npm run build
```

## How emails become feed items

- **Body:** an item shows the HTML part, or the text part when the HTML shows nothing. Plain text becomes HTML with its line breaks and links.
- **Active content:** scripts, frames, event handlers and script links are removed. The page for a single email is also sandboxed.
- **Images and attachments:** up to 256 KB of inline images per email are embedded. Every other attachment is dropped, and the item names it.
- **Dates:** an email whose date is missing, unreadable or in the future gets its arrival time.
- **Repeated deliveries:** an email that arrives twice appears once. The Worker recognises it by its Message-ID, sender, subject and body together.
- **Large emails:** the feed links to an email of more than 500,000 characters instead of including it. Past 4,000,000 characters the end is cut off, and the item says so.
- **Lost entries:** KV has no locking, so two emails that arrive together can drop each other from the feed's list. The Worker lists a dropped email again when the next email for that feed arrives. Emails stored before they had IDs stay as they are.
- **Refused emails:** ForwardEmail returns an email to its sender when no recipient is a feed (404) or the sender is not allowed (403). It retries after any other failure.

## Deleting a feed with many emails

A delete removes the feed's stored emails in the same request. Cloudflare lets one request make 1,000 KV operations, which is enough for about 980 emails. The free plan also allows 1,000 KV deletes a day. A delete that reaches a limit reports an error and leaves the feed on the dashboard: delete it again to remove the rest, the next day if the daily quota ran out.

## Configuration notes

- `wrangler-example.toml` is the template; `wrangler.toml` is generated locally.
- Keep `compatibility_date` fresh when doing runtime upgrades.
- `ADMIN_PASSWORD` is a Cloudflare Worker secret, not a plain env var in config.

## Security notes

- Inbound webhook access is IP-restricted to ForwardEmail MX sources.
- Admin auth uses a signed, `HttpOnly`, `Secure`, `SameSite=Strict` cookie.
- A signed-out admin request whose `Accept` header includes `application/json` gets a 401 with a JSON error; every other one is redirected to the login page.
- Admin responses are `no-store` to avoid cache leakage.
- A feed and its email pages answer only at an address with the feed's key. Copy the address from the admin page. **Make a New Address** on a feed's Emails page replaces the key, and the old address then stops working. A feed made before addresses had keys needs that step once.
- For high-value feeds, set `Allowed senders` so only known sender addresses/domains are accepted.
- You should use a strong admin password and rotate periodically.

## Continuous deployment

`.github/workflows/ci.yml` runs the tests and a dry-run bundle on every pull request and push. A push to `main` then deploys the Worker with `wrangler deploy --env production` and checks that `/admin/login` answers. To redeploy without a code change, run the workflow from the Actions tab (`workflow_dispatch`).

The deploy job reads three repository secrets:

| Secret                  | Holds                                                            |
| ----------------------- | ---------------------------------------------------------------- |
| `WRANGLER_TOML`         | The whole generated `wrangler.toml`, which stays out of the repo |
| `CLOUDFLARE_API_TOKEN`  | An account-owned token: Workers `Editor` on this Worker          |
| `CLOUDFLARE_ACCOUNT_ID` | The Cloudflare account ID                                        |

The workflow deploys without the `routes` list, so it changes no route and the attached custom domain stays. To attach another hostname, run `npm run deploy` once from a local clone.

`ADMIN_PASSWORD` stays a Worker secret in Cloudflare; a deploy keeps it. To change it, run `npx wrangler secret put ADMIN_PASSWORD --env production` from a local clone.

## Upgrading dependencies

Renovate (`renovate.json`) keeps dependencies current. Minor and patch updates share one PR and merge themselves once CI is green and the release is 7 days old, which deploys them. Major updates open their own PRs and wait for review.

To refresh dependencies by hand:

```bash
npm outdated
npm install
npm test
npm run build
```

Then update `compatibility_date` in the `WRANGLER_TOML` secret and merge to `main`.

## License

MIT
