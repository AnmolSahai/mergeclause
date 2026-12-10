import { createHash, timingSafeEqual } from "node:crypto";

/** Empty or missing expected token means auth is off. Comparison is on SHA-256 digests. */
export function bearerMatches(authorization: string | null, expected: string | undefined): boolean {
  if (expected === undefined || expected.length === 0) return true;
  const prefix = "Bearer ";
  const provided = authorization !== null && authorization.startsWith(prefix) ? authorization.slice(prefix.length) : "";
  const left = createHash("sha256").update(provided).digest();
  const right = createHash("sha256").update(expected).digest();
  return timingSafeEqual(left, right);
}

export function configuredToken(value: string | undefined): string | undefined {
  if (value === undefined || value.length === 0) return undefined;
  return value;
}

/** A missing secret never matches. `bearerMatches` treats a missing token as auth off. */
export function secretMatches(authorization: string | null, expected: string | undefined): boolean {
  if (expected === undefined || expected.length === 0) return false;
  return bearerMatches(authorization, expected);
}
