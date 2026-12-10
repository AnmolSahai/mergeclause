# Hosted MCP

The hosted server is `https://mcp.mergeclause.com/mcp`. It runs from this repository as the Worker `mergeclause-mcp` (`deploy/cloudflare/wrangler.hosted.jsonc`). Cursor, Claude, and ChatGPT add that URL. Nothing is installed.

Self-hosting stays on `wrangler.jsonc`. That file has no D1 database and no OAuth. `HOSTED` is unset, so the Worker keeps the single `MERGECLAUSE_TOKEN` behavior.

## Why this hostname

`mergeclause.com/mcp` would put contract-sized request bodies and the OAuth discovery documents on the marketing Worker (`mergeclause-landing`). That Worker serves the site, verifies Stripe signatures, and issues commercial license tokens. The document engine, the stateless `/mcp` handler, and pdf.js already live here.

OAuth for MCP is origin-scoped. The protected-resource document, the authorization server, dynamic client registration, and the MCP endpoint stay on one host: `mcp.mergeclause.com`. The landing Worker does not proxy document bytes. When a Stripe subscription changes, it sends one authenticated POST to this Worker.

A self-host deploy is a different Wrangler config, so it does not create the D1 database or the KV namespace.

## What is stored

The Free plan may store documents. The Hosted plan ($19/month) has no data storage. Clause history and blame are not offered, because they need a repository.

The hosted database stores the account email, a SHA-256 hash of each API key (the key itself is returned once), the plan, Stripe customer and subscription ids, and the monthly tool-call count. OAuth grants and dynamic client registrations live in KV. Props on a grant are the account id. The API key is not written into the grant.

## Plans

| Plan | Price | Tool calls per UTC calendar month | Documents |
| --- | --- | --- | --- |
| Free | $0 | 50 | May store documents |
| Hosted | $19/month | 1,000 | No data storage |

`tools/call` counts only after the tool succeeds. A call the tool rejects is not counted, and a platform failure that kills the isolate is not counted because the counter runs after the result is produced. `initialize`, `tools/list`, and the `usage` tool do not count. A batch of JSON-RPC messages is rejected; send one message per request.

At the cap the call is not run. The response is a tool result with `isError: true` and the text `Monthly tool-call limit reached (used/limit on the plan for YYYY-MM)`, including `https://mergeclause.com/pricing/`. `X-Mergeclause-Calls-Remaining` is `0`. Under the cap, that header is the number left after a successful call. A rejected call leaves the count unchanged.

`usage` returns the plan, the limit, the used count, the remaining count, the `YYYY-MM` month, and the UTC instant the count resets. `POST /internal/usage` returns that same snapshot for an email. It does not increment the count. The request is in the billing contract below.

`active`, `trialing`, and `past_due` use the paid cap. `canceled`, `unpaid`, `incomplete`, `incomplete_expired`, `paused`, and any other status use the free cap. A `customer.subscription.deleted` event is stored as `canceled`.

## API keys

`POST /internal/accounts` creates a free account. The response includes `apiKey` once, shaped `mc_live_` plus 43 base64url characters. Only the hash is stored.

Cursor and any client that can send a header use:

```text
Authorization: Bearer mc_live_...
```

`POST /internal/api-keys` revokes the current keys and returns a new one. A 409 from `POST /internal/accounts` means the email already exists and does not include a key.

## OAuth

`@cloudflare/workers-oauth-provider` (1.4.2) is the authorization server and the resource server. It implements OAuth 2.1 with PKCE S256, RFC 7591 dynamic client registration, RFC 8414 metadata, and RFC 9728 protected-resource metadata. Client ID Metadata Documents are enabled for Claude and ChatGPT. Private-use redirect URIs are allowed so a native client can register one beside an https callback.

| | |
| --- | --- |
| MCP endpoint | `https://mcp.mergeclause.com/mcp` |
| Protected resource metadata | `https://mcp.mergeclause.com/.well-known/oauth-protected-resource/mcp` |
| Authorization server metadata | `https://mcp.mergeclause.com/.well-known/oauth-authorization-server` |
| Authorization | `https://mcp.mergeclause.com/authorize` |
| Token | `https://mcp.mergeclause.com/oauth/token` |
| Registration | `https://mcp.mergeclause.com/oauth/register` |
| Scope | `mcp:tools` |

An unauthenticated `POST /mcp` returns 401 with `WWW-Authenticate` pointing at the protected-resource metadata. The consent page asks for the account's API key, checks it, and stores only the account id on the grant. The key is not kept.

## Connect

The URL is exactly `https://mcp.mergeclause.com/mcp`. The protected-resource `resource` field is that URL.

### Cursor

In `.cursor/mcp.json` (or the project MCP settings), add a remote server and send the API key as a header:

```json
{
  "mcpServers": {
    "mergeclause": {
      "url": "https://mcp.mergeclause.com/mcp",
      "headers": {
        "Authorization": "Bearer mc_live_..."
      }
    }
  }
}
```

### Claude

Claude connects from Anthropic's network, on port 443.

1. Open Customize → Connectors, or the Connectors directory.
2. Add a custom connector.
3. Enter `https://mcp.mergeclause.com/mcp`.
4. Leave the sign-in method on OAuth. Claude's OAuth client (CIMD) or automatic registration (DCR) both work. Leave the client id and secret empty.
5. Connect. On the mergeclause page, paste the API key and choose Allow.

If the dialog offers an API key instead of OAuth, paste the same `mc_live_...` key. That is the same bearer token Cursor sends.

### ChatGPT

ChatGPT connects to a public HTTPS MCP server. Custom MCP servers are added from Plugins on the web (Business, Enterprise, and Edu workspaces follow their own admin rules).

1. Open Plugins.
2. Choose the plus button, then Add custom MCP server.
3. Enter a name. Under Connection, enter `https://mcp.mergeclause.com/mcp`.
4. Choose OAuth. CIMD or DCR both work. Do not set a static client secret.
5. Accept the risk warning and create the plugin.
6. When the browser opens the mergeclause page, paste the API key and choose Allow.

Install the plugin, then invoke it with `@` in a new chat.

## Billing contract

The Stripe webhook stays in [mergeclause-landing](https://github.com/AnmolSahai/mergeclause-landing) at `https://mergeclause.com/api/stripe/webhook`. This Worker does not verify Stripe signatures. The landing Worker does, then calls:

```http
POST https://mcp.mergeclause.com/internal/billing
Authorization: Bearer <HOSTED_BILLING_SECRET>
Content-Type: application/json
```

```json
{
  "email": "person@example.com",
  "stripeCustomerId": "cus_...",
  "stripeSubscriptionId": "sub_...",
  "stripeStatus": "active",
  "stripeEventId": "evt_...",
  "stripeEventType": "customer.subscription.updated"
}
```

`stripeEventType` is one of `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, or `customer.subscription.deleted`. `stripeStatus` is the subscription status (`active`, `trialing`, `past_due`, `canceled`, `unpaid`, `incomplete`, `incomplete_expired`, or `paused`). For `customer.subscription.deleted`, send `canceled`; this server stores `canceled` even if the body says otherwise.

A 200 body:

```json
{
  "accountId": "acct_...",
  "email": "person@example.com",
  "plan": "paid",
  "limit": 1000,
  "stripeStatus": "active",
  "created": true,
  "duplicate": false,
  "apiKey": "mc_live_..."
}
```

`apiKey` is present only when `created` is true. A repeated `stripeEventId` returns the current account with `duplicate: true` and no key. `409` and `{ "error": "email_in_use" }` means that email already belongs to a different account; do not retry that event. `500` and `{ "error": "request_failed" }` means retry.

Free signup is not a Stripe event. The landing Worker calls:

```http
POST https://mcp.mergeclause.com/internal/accounts
Authorization: Bearer <HOSTED_BILLING_SECRET>
Content-Type: application/json

{ "email": "person@example.com" }
```

`201` includes `apiKey`. `409` and `{ "error": "account_exists", "accountId", "plan", "limit" }` means the person already has an account. Lost keys use `POST /internal/api-keys` with the same body and the same bearer secret; the old keys stop working. There is no second rotate route.

The landing `/manage` page reads the current month with:

```http
POST https://mcp.mergeclause.com/internal/usage
Authorization: Bearer <HOSTED_BILLING_SECRET>
Content-Type: application/json

{ "email": "person@example.com" }
```

The email is trimmed and lowercased, the same way the other internal routes do. The handler reads `usage_monthly` for the current UTC month and does not insert or increment a row. `used` and `remaining` match `X-Mergeclause-Calls-Remaining` on a request that is not a counted tool call, such as `tools/list` or the `usage` tool. A counted `tools/call` lowers that header by one because it reserves the call first. This route does not.

A 200 body:

```json
{
  "accountId": "acct_...",
  "email": "person@example.com",
  "plan": "free",
  "limit": 50,
  "used": 12,
  "remaining": 38,
  "month": "2026-12",
  "resets": "2027-01-01T00:00:00.000Z",
  "stripeStatus": null
}
```

`plan` is `free` or `paid`. `limit` is 50 or 1000. `month` is `YYYY-MM`. `resets` is the first instant of the next UTC month. `stripeStatus` is the stored subscription status, or `null` when the account has none. Counts from the previous or next month are not included.

`404` and `{ "error": "account_not_found" }` means that email has no hosted account. `401` and `{ "error": "unauthorized" }` means the bearer secret is missing or wrong. `400` means the body is not JSON, or the email cannot be used. This route does not return an API key and does not change the plan.

These routes are not for the browser. The billing secret stays on the two Workers.

### Landing follow-up

In `worker/webhook.ts`, when the plan is `hosted`, do not sign a commercial license and do not email a license key.

1. On `checkout.session.completed`, if metadata `plan` is `hosted` and `payment_status` is `paid`, POST `/internal/billing` with `stripeStatus: "active"` and the subscription id. Store `hosted` on that subscription the same way `monthly` and `annual` are stored today, so later subscription events still know the product. Skip storage only when you also set subscription metadata `plan=hosted` and read it on every event.
2. On `customer.subscription.created` and `customer.subscription.updated`, if the stored plan or metadata `plan` is `hosted`, POST `/internal/billing` with the subscription's `status`.
3. On `customer.subscription.deleted`, POST `/internal/billing` with `stripeStatus: "canceled"`.
4. If the response has `apiKey`, email it once with Resend, using the Stripe event id as the idempotency key. If `duplicate` is true, do not send again. If the account already existed, the response has no key; the email can say the hosted plan is now paid and the current key still works.
5. A non-hosted plan must not call `/internal/billing`.

Pricing page (`src/pages/pricing.astro` and `pricing.md`): add a Hosted card at $19/month for 1,000 tool calls, and a free card at 50 calls. The paid button is a Payment Link. The free button posts to a new landing route that calls `POST /internal/accounts` and emails the key. State that the Free plan may store documents and that the Hosted plan ($19/month) has no data storage. Blame and clause history are not on this plan. This card is not the $499 commercial license, and it is not the free Community license.

Payment Link: Checkout Session metadata `plan` = `hosted`. Subscription metadata `plan` = `hosted`. Price is $19 USD per month.

New landing settings, same secret value on both Workers:

| Name | Kind | Where |
| --- | --- | --- |
| `HOSTED_BILLING_SECRET` | Secret | `mergeclause-landing` and `mergeclause-mcp` |
| `HOSTED_MCP_URL` | Plain text variable | `mergeclause-landing`, value `https://mcp.mergeclause.com` |

## Deploy

The official D1 database and KV namespace already exist. `migrations/0001_hosted.sql` is already applied and recorded in `d1_migrations`. Do not create them again.

| Resource | Name | Id |
| --- | --- | --- |
| D1 database | `mergeclause-hosted` | `408ba74f-a1da-4c23-92d2-73d16c346fa5` |
| KV namespace | `mergeclause-oauth` | `d7e30dc9b56f4902a91e17cd355f47bf` |

Those ids are `d1_databases[0].database_id` and `kv_namespaces[0].id` in `wrangler.hosted.jsonc`. The Worker name is `mergeclause-mcp`. The route `mcp.mergeclause.com` is a custom domain on the zone that already serves `mergeclause.com`. This deploy does not replace a self-host Worker named `mergeclause`.

`mergeclause-workers` depends on `mergeclause-core` with `workspace:*`. That protocol resolves only when `pnpm install` runs at the repository root, next to `pnpm-workspace.yaml` and `pnpm-lock.yaml`. The Worker imports `packages/core` source, and Wrangler bundles it. There is no separate package build. A Workers Builds root directory of `deploy/cloudflare` runs install in that folder, where `workspace:*` is not a workspace, and the install fails.

Workers Builds for Worker `mergeclause-mcp`, Settings > Build. Root directory is the repository root, where `.nvmrc` (`22`) and `"packageManager": "pnpm@10.33.4"` are read. Leave preview builds off. This config binds the production D1 database and KV namespace. A preview command that uses `wrangler.hosted.jsonc` would use those same resources.

| Setting | Value |
| --- | --- |
| Root directory | `/` |
| Production branch | `main` |
| Build command | `pnpm install --frozen-lockfile` |
| Deploy command | `pnpm --dir deploy/cloudflare exec wrangler d1 migrations apply mergeclause-hosted --remote --config wrangler.hosted.jsonc && pnpm --dir deploy/cloudflare exec wrangler deploy --config wrangler.hosted.jsonc` |
| Preview builds | Off |

The default Workers Builds API token includes Workers Scripts and KV. It does not include D1. Add D1 Edit on that token so the migrations command can read `d1_migrations`. `0001_hosted.sql` is already applied; the command skips it and applies only migrations added later.

`secrets.required` lists `HOSTED_BILLING_SECRET`. Wrangler refuses `wrangler deploy` while that secret is absent. If Worker `mergeclause-mcp` does not exist yet, the secret cannot be stored first: `wrangler secret put` needs the Worker. The first deploy fails unless that command also passes `--secrets-file` (a file of `NAME=value` lines that is not committed). After the Worker exists, a later deploy still fails until the secret is stored on it. Workers Builds does not prompt. Set the secret with a one-time `--secrets-file` deploy, or remove it from `secrets.required`, deploy, then add the secret in the dashboard (Settings > Variables and Secrets). This repository does not contain the value. Once the secret is on the Worker, later deploys inherit it.

The Cloudflare account is on Workers Paid. `wrangler.hosted.jsonc` sets `limits.cpu_ms` to 60000 and `WORKERS_PAID_CPU` to `true`, so a Common Paper merge runs instead of stopping at the free-budget gate. Removing `WORKERS_PAID_CPU` turns that gate back on: merges are refused, and a file over 2,048 bytes is refused before it is parsed.

`HOSTED_RESOURCE` is the plain variable `https://mcp.mergeclause.com/mcp`. It is the OAuth resource identifier and must match the URL clients enter. Change it only if the hostname changes, and enter that same URL in the client.

### Forks

A fork creates its own database and namespace, then replaces the two ids above.

From `deploy/cloudflare`, after `pnpm install --frozen-lockfile` at the repository root:

```bash
npx wrangler d1 create mergeclause-hosted --config wrangler.hosted.jsonc
npx wrangler kv namespace create OAUTH_KV --config wrangler.hosted.jsonc
```

Put the printed D1 id in `d1_databases[0].database_id` and the KV id in `kv_namespaces[0].id`. Then:

```bash
npx wrangler d1 migrations apply mergeclause-hosted --config wrangler.hosted.jsonc --remote
npx wrangler secret put HOSTED_BILLING_SECRET --config wrangler.hosted.jsonc
npx wrangler deploy --config wrangler.hosted.jsonc
```

`wrangler secret put` fails until the Worker exists. On that first deploy, pass `--secrets-file` instead of `secret put`.
