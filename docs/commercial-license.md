# Commercial license

Three licenses. The check never blocks or changes a command. There is no nag banner. `init`, `commit`, `log`, `blame`, `diff`, `merge`, `text`, `revisions`, `accept`, `reject`, `trace`, `check`, and `mcp` do not read the key and do not contact the network.

| License | Price | Who |
| --- | --- | --- |
| AGPL-3.0 (`LICENSE`) | Free | Open source. Comply with the AGPL. |
| Community (`COMMUNITY_LICENSE.md`) | Free | Annual gross revenue under US$1M, 5 or fewer developers using mergeclause, not a government entity, and not more than US$3M in outside funding. The organization attests itself. Same use rights as the paid license. No support commitment. Draft, pending attorney review. |
| Commercial (`COMMERCIAL_LICENSE.md`) | $499/month or $4,990/year | Everyone else who wants those commercial rights. No time-limited free trial. |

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

- `Community license: {company or email} · valid until {date}` when `plan` is `community`
- `Licensed to {company or email} · {plan} · valid until {date}` for every other plan, including `commercial`, `monthly`, and `annual`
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

The signed bytes are the UTF-8 of the first segment, the text before the dot, not the raw JSON. JSON fields are `lid`, `email`, `company`, `plan`, `product`, `seats`, `issued`, `expires`, `sub`, and optionally `kid`. `product` and `seats` are the number `1`, not the string `"1"`. New tokens put `kid` first. `kid` is the RFC 7638 thumbprint of the signing public key, `base64url(SHA-256)` of `{"crv":"Ed25519","kty":"OKP","x":"..."}`. The token is expired when `Date.parse(expires) <= Date.now()`. A missing `kid` selects the `default` public key. A thumbprint `kid` selects the pasted key with that `x`. Field order does not matter to the parser. The signature still has to match the bytes the landing worker signed.

## Community key

The landing worker issues a Community key by signing the same claims with `plan` set to the exact string `community` (`COMMUNITY_LICENSE_PLAN` in `packages/core/src/license.ts`). The string `Community` is a different plan and keeps the `Licensed to` line.

| Field | JSON type | What the verifier requires |
| --- | --- | --- |
| `lid` | string | Present. |
| `email` | string | Present. Printed when `company` is blank. |
| `company` | string | Present. Organization name printed after `Community license:`. |
| `plan` | string | Present. `community` for this tier. |
| `product` | number | Exactly `1`. |
| `seats` | number | Exactly `1`. |
| `issued` | string | Present. |
| `expires` | string | Present. Expired when `Date.parse(expires) <= Date.now()`. If `Date.parse` returns `NaN`, the token is invalid, not expired. |
| `sub` | string | Present. The verifier does not interpret it. |
| `kid` | string, optional | Omit it, or send a non-empty string. A new token puts `kid` first. It is the thumbprint above. |

Every field except `kid` is required. An empty string is still a string. A missing field, a non-string, or `product` / `seats` other than the number `1` makes the token malformed. Extra JSON fields are allowed. The parser ignores them, and they remain inside the signed segment. The whole token, payload segment plus signature, must be at most 8192 characters.

## Library and MCP

```ts
import { licenseStatus } from "mergeclause-core";

const status = await licenseStatus();
```

`licenseStatus({ online: true })` is the same opt-in POST. The default call is offline.

The MCP tool `license_status` is read-only and offline. It does not take arguments and it does not phone home. The Cloudflare Worker build does not expose it.

## Public key

The production public key lives here, and only here: `LICENSE_PUBLIC_KEYS` in `packages/core/src/license-keys.ts`.

The `default` entry is the Ed25519 JWK `{"kty":"OKP","crv":"Ed25519","x":"xb9pBSbqhdY8LAwewOdUYl5YyUWjmN9ijJcnFJ2PfVw"}`. Its RFC 7638 thumbprint, `base64url(SHA-256)` of `{"crv":"Ed25519","kty":"OKP","x":"xb9pBSbqhdY8LAwewOdUYl5YyUWjmN9ijJcnFJ2PfVw"}`, is `bKl4XEmK7Suk8LGcHCyX0fhd_UFs0dPqOuFCCNUPBIY`. The map key stays `default`. A token with no `kid` uses that entry. A token whose `kid` is that thumbprint matches the same `x`. `GET /api/license/public-key` on the landing site returns the same JWK plus `kid`. You do not copy `kid` into the map key.

When the signing key rotates, add the new JWK and keep the old one so tokens already issued still verify. Generate the next key in [AnmolSahai/mergeclause-landing](https://github.com/AnmolSahai/mergeclause-landing) with `npm run keypair`.

A map whose only `x` values are `LICENSE_PUBLIC_KEY_PLACEHOLDER` still reports `license verification not configured` and exits 0. The shipped map is not that placeholder. The test `ships a real Ed25519 public key and its thumbprint` in `packages/core/test/license.test.ts` asserts the production `x` and that thumbprint. Do not commit a test keypair as the production key. Tests generate a throwaway keypair in memory.
