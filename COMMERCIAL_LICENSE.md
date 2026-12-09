# mergeclause commercial license

Free for open-source projects and internal evaluation. Production use inside a proprietary or closed-source product requires a commercial license at $499/month or $4,990/year.

There is no free trial.

The check is local and optional. `mergeclause license` reads `MERGECLAUSE_LICENSE` or `$XDG_CONFIG_HOME/mergeclause/license` (`~/.config/mergeclause/license` when `XDG_CONFIG_HOME` is unset) and verifies an Ed25519 token offline. It never blocks a feature, prints a nag, or changes `diff`, `merge`, `check`, or any other command. Exit status is 1 only when you run `mergeclause license` and the key is invalid or expired. No key is a normal AGPL install and exits 0.

`mergeclause license --online` is the only network call in this repository. It POSTs `{ "key" }` to `https://mergeclause.com/api/license/verify` and prints `active`, `past_due`, `canceled`, or `unknown`. A canceled key is `valid: false`. If that request fails, the offline result still prints.

Paste the public JWK from `npm run keypair` in the landing repo into `LICENSE_PUBLIC_KEYS` in `packages/core/src/license-keys.ts`. Until that placeholder is replaced, a present key reports `license verification not configured`.

TODO: checkout and contact link. The owner will supply the URL.

The open-source grant is the GNU Affero General Public License v3.0 in `LICENSE`. The commercial license is a separate grant from the copyright holder. It is not negotiated in this file, and no payment processor is wired up in this repository.
