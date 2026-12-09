# Commercial license

Open-source use under AGPLv3 is free. A commercial license for proprietary products is $499/month or $4,990/year. There is no free trial.

The check never blocks or changes a command. There is no nag banner. `diff`, `merge`, `check`, `init`, `commit`, `log`, `blame`, and `mcp` do not read the key and do not contact the network.

## Where the key lives

`MERGECLAUSE_LICENSE`, or the file `$XDG_CONFIG_HOME/mergeclause/license`. When `XDG_CONFIG_HOME` is unset, that file is `~/.config/mergeclause/license`. The environment variable wins when it is non-empty.

## Commands

```bash
mergeclause license
mergeclause license verify
mergeclause license verify --json
mergeclause license --online
```

`mergeclause license` prints one of:

- `Licensed to {company or email} · {plan} · valid until {date}`
- `No commercial license found (open-source AGPLv3 use is free)`
- `Invalid or expired license key`
- `license verification not configured`

Exit status is 0 when there is no key, the key is valid, or verification is not configured yet. Exit status is 1 only when this command is run and the key is invalid or expired. `{date}` is the UTC calendar date of `expires`.

`--online` POSTs `{ "key" }` to `https://mergeclause.com/api/license/verify` and appends `active`, `past_due`, `canceled`, or `unknown`. A canceled subscription comes back as `valid: false` with `status: "canceled"`, plus `plan`, `email`, `company`, and `expires`. If the machine is offline, the response is not that shape, or the server returns 405, the offline line still prints and the command adds `online status unavailable`. No other command phones home. Nothing is sent except that POST body.

## Token

The landing worker issues:

```text
base64url(UTF-8 JSON) + "." + base64url(Ed25519 signature)
```

The signed bytes are the UTF-8 of the first segment, the text before the dot. JSON fields are `lid`, `email`, `company`, `plan`, `product`, `seats`, `issued`, `expires`, `sub`, and optionally `kid`. `product` and `seats` are `1`. New tokens put `kid` first. `kid` is the RFC 7638 thumbprint of the signing public key, `base64url(SHA-256)` of `{"crv":"Ed25519","kty":"OKP","x":"..."}`. The token is expired when `Date.parse(expires) <= Date.now()`. A missing `kid` selects the `default` public key. A thumbprint `kid` selects the pasted key with that `x`.

## Library and MCP

```ts
import { licenseStatus } from "mergeclause-core";

const status = await licenseStatus();
```

`licenseStatus({ online: true })` is the same opt-in POST. The default call is offline.

The MCP tool `license_status` is read-only and offline. It does not take arguments and it does not phone home. The Cloudflare Worker build does not expose it.

## Public key

Paste the public JWK here, and only here: `LICENSE_PUBLIC_KEYS` in `packages/core/src/license-keys.ts`.

Generate it in [AnmolSahai/mergeclause-landing](https://github.com/AnmolSahai/mergeclause-landing) with `npm run keypair`. Paste the printed `{ "kty": "OKP", "crv": "Ed25519", "x": "..." }` over the `default` entry. `GET /api/license/public-key` returns the same JWK plus `kid`. You do not copy `kid` into the map key: a token whose `kid` is that thumbprint matches the pasted `x`. Add another JWK when the signing key rotates, and keep the previous one so tokens already issued still verify.

While `x` is `LICENSE_PUBLIC_KEY_PLACEHOLDER`, a present key reports `license verification not configured` and the command exits 0. The test `ships the placeholder instead of a real signing key` in `packages/core/test/license.test.ts` asserts that placeholder. Update the test when you paste the real JWK. Do not commit a test keypair as the production key. Tests generate a throwaway keypair in memory.
