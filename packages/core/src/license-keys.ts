/**
 * PASTE THE PUBLIC JWK HERE. This is the only place.
 *
 * `mergeclause license`, `licenseStatus()`, and the MCP tool `license_status`
 * all read this map. No other command contacts the network.
 *
 * In AnmolSahai/mergeclause-landing run `npm run keypair` and paste the
 * printed public JWK over the `default` entry (`kty`, `crv`, `x`, and `kid`
 * if it is present). Tokens with no `kid` use `default`. A token `kid` is the
 * RFC 7638 thumbprint of the public key, and it matches the pasted `x`
 * without a second map entry. When a signing key rotates, add the new JWK
 * and keep the old one so tokens already issued still verify.
 *
 * Leave `x` as LICENSE_PUBLIC_KEY_PLACEHOLDER until that key exists.
 * A placeholder reports "license verification not configured" and exits 0.
 * `packages/core/test/license.test.ts` asserts this placeholder; update that
 * test when you paste the real JWK.
 */
export interface LicensePublicJwk {
  kty: "OKP";
  crv: "Ed25519";
  x: string;
  /** From `GET /api/license/public-key`. Lookup uses the thumbprint of `x`. */
  kid?: string;
}

export const LICENSE_PUBLIC_KEY_PLACEHOLDER = "REPLACE_WITH_PUBLIC_JWK_X";

export const DEFAULT_LICENSE_KEY_ID = "default";

export const LICENSE_PUBLIC_KEYS: Readonly<Record<string, LicensePublicJwk>> = {
  [DEFAULT_LICENSE_KEY_ID]: {
    kty: "OKP",
    crv: "Ed25519",
    x: LICENSE_PUBLIC_KEY_PLACEHOLDER,
  },
};
