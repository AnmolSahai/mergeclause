/**
 * Production Ed25519 public key. This is the only place.
 *
 * `mergeclause license`, `licenseStatus()`, and the MCP tool `license_status`
 * all read this map. No other command contacts the network.
 *
 * Tokens with no `kid` use `default`. A token `kid` is the RFC 7638 thumbprint
 * of the public key, `signingKeyId(x)`, and it matches this entry without a
 * second map key. The thumbprint of the `default` key is
 * `bKl4XEmK7Suk8LGcHCyX0fhd_UFs0dPqOuFCCNUPBIY`. When a signing key rotates,
 * add the new JWK and keep the old one so tokens already issued still verify.
 *
 * `LICENSE_PUBLIC_KEY_PLACEHOLDER` is not a key. A map whose only `x` values
 * are that placeholder reports "license verification not configured" and exits 0.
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
    x: "xb9pBSbqhdY8LAwewOdUYl5YyUWjmN9ijJcnFJ2PfVw",
  },
};
