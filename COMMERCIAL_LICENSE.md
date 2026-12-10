# mergeclause commercial license

mergeclause is offered three ways:

1. **AGPL.** Free, for open source. The grant is the GNU Affero General Public License v3.0 in `LICENSE`.
2. **Community.** Free, for a small organization that qualifies under `COMMUNITY_LICENSE.md`. It is a commercial license, not the AGPL, and it has no support commitment. The organization attests to the limits itself.
3. **Commercial.** Paid, at $499 per month or $4,990 per year, for everyone else who wants those same commercial rights. There is no time-limited free trial of this paid license.

The Community license and this paid license give the same use rights: use, reproduction, and modification of mergeclause, and distribution of it as part of the licensee's own products and services, including proprietary, closed-source, and hosted products, without the AGPL's source-offer and copyleft conditions. The Community grant is written out in `COMMUNITY_LICENSE.md`. The price is the amount in item 3. Checkout links are in the next section. No payment processor is wired up in this repository; the links open Stripe-hosted pages. Any support sold with the paid license is not set out in this file.

The check is local and optional. `mergeclause license` reads `MERGECLAUSE_LICENSE` or `$XDG_CONFIG_HOME/mergeclause/license` (`~/.config/mergeclause/license` when `XDG_CONFIG_HOME` is unset) and verifies an Ed25519 token offline. It never blocks a feature, prints a nag, or changes `diff`, `merge`, `check`, or any other command. Exit status is 1 only when you run `mergeclause license` and the key is invalid or expired. No key is a normal AGPL install and exits 0.

A key with `plan` set to `community` prints `Community license: {company or email} · valid until {date}`. Any other plan string, including `commercial`, `monthly`, and `annual`, prints `Licensed to {company or email} · {plan} · valid until {date}`.

`mergeclause license --online` is the only network call in this repository. It POSTs `{ "key" }` to `https://mergeclause.com/api/license/verify` and prints `active`, `past_due`, `canceled`, or `unknown`. A canceled key is `valid: false`. If that request fails, the offline result still prints.

The production public key is the `default` entry in `packages/core/src/license-keys.ts`. Its RFC 7638 thumbprint is `bKl4XEmK7Suk8LGcHCyX0fhd_UFs0dPqOuFCCNUPBIY`. A missing key still prints the AGPL line and exits 0. An invalid or expired key exits 1.

## Checkout

The paid license is $499 per month or $4,990 per year.

- $499/month: https://buy.stripe.com/6oUeVd08GfKScUL16n0gw03
- $4,990/year: https://buy.stripe.com/dRm3cv9Jg56e5sjg1h0gw04

This repository does not publish a contact email. Questions about a license go to the maintainer through https://github.com/AnmolSahai/mergeclause. A lost or rotated key is handled at https://mergeclause.com/manage.
