import { webcrypto } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_LICENSE_KEY_ID,
  LICENSE_PUBLIC_KEY_PLACEHOLDER,
  LICENSE_PUBLIC_KEYS,
  type LicensePublicJwk,
} from "./license-keys.js";

const subtle = webcrypto.subtle;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/** Matches the landing worker's reject cap for the `key` field. */
const MAX_TOKEN_LENGTH = 8192;
const MAX_FILE_BYTES = 16_384;
const ONLINE_TIMEOUT_MS = 10_000;

/**
 * Only `mergeclause license --online` uses this URL.
 * Body is `{ "key" }`. A 200 response is
 * `{ valid, status: "active" | "past_due" | "canceled" | "unknown", plan, email, company, expires }`.
 * `canceled` comes back with `valid: false`.
 */
export const LICENSE_VERIFY_URL = "https://mergeclause.com/api/license/verify";

/**
 * Exact `plan` string on a Community license key.
 * The landing worker must send this value. Other plan strings stay licensed and keep the paid-plan label.
 */
export const COMMUNITY_LICENSE_PLAN = "community";

export interface LicensePayload {
  lid: string;
  email: string;
  company: string;
  plan: string;
  product: 1;
  seats: 1;
  issued: string;
  expires: string;
  sub: string;
  kid?: string;
}

export type LicenseState = "missing" | "unconfigured" | "valid" | "expired" | "invalid";

export type LicenseFailureReason = "missing" | "unconfigured" | "malformed" | "bad_signature" | "unknown_kid" | "expired";

export type LicenseOnlineStatus = "active" | "past_due" | "canceled" | "unknown" | "unavailable";

export interface LicenseOnline {
  status: LicenseOnlineStatus;
  valid?: boolean;
  plan?: string;
  email?: string;
  company?: string;
  expires?: string;
}

export interface LicenseStatus {
  state: LicenseState;
  message: string;
  exitCode: 0 | 1;
  reason?: LicenseFailureReason;
  licensedTo?: string;
  plan?: string;
  expires?: string;
  payload?: LicensePayload;
  online?: LicenseOnline;
}

export interface LicenseStatusOptions {
  /** Token to check. When omitted, `MERGECLAUSE_LICENSE` then the config file. */
  key?: string;
  env?: NodeJS.ProcessEnv;
  /** Home directory used when `XDG_CONFIG_HOME` is unset. */
  home?: string;
  /** Milliseconds. Expiry is `Date.parse(expires) <= now`. */
  now?: number;
  /** Kid → public JWK. Defaults to the embedded placeholder map. */
  keys?: Readonly<Record<string, LicensePublicJwk>>;
  /** POST the key for subscription status. Off by default. No other call site sets this. */
  online?: boolean;
  fetchImpl?: typeof fetch;
  verifyUrl?: string;
}

/**
 * Offline Community and commercial license check for library users.
 * A missing key and a valid key both return exitCode 0. Invalid and expired return 1.
 * The result never gates any other mergeclause feature. Network is used only when `online` is true.
 */
export async function licenseStatus(options: LicenseStatusOptions = {}): Promise<LicenseStatus> {
  const env = options.env ?? process.env;
  const keys = options.keys ?? LICENSE_PUBLIC_KEYS;
  const now = options.now ?? Date.now();
  const token = await resolveToken(options, env);
  if (!token) return finish(baseResult("missing", "missing"), false, undefined);

  if (!anyConfigured(keys)) {
    const offline = baseResult("unconfigured", "unconfigured");
    return finish(offline, options.online === true, await maybeOnline(options, token));
  }

  if (token.length > MAX_TOKEN_LENGTH) {
    const offline = baseResult("invalid", "malformed");
    return finish(offline, options.online === true, await maybeOnline(options, token));
  }

  const verified = await verifyOffline(token, keys, now);
  return finish(verified, options.online === true, await maybeOnline(options, token));
}

export function licenseFilePath(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const xdg = env.XDG_CONFIG_HOME?.trim();
  const base = xdg ? xdg : join(home, ".config");
  return join(base, "mergeclause", "license");
}

async function resolveToken(options: LicenseStatusOptions, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  if (options.key !== undefined) return cleanKey(options.key);
  const fromEnv = env.MERGECLAUSE_LICENSE;
  if (typeof fromEnv === "string") {
    const cleaned = cleanKey(fromEnv);
    if (cleaned) return cleaned;
  }
  return readStoredKey(env, options.home ?? homedir());
}

async function readStoredKey(env: NodeJS.ProcessEnv, home: string): Promise<string | undefined> {
  const path = licenseFilePath(env, home);
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > MAX_FILE_BYTES) return undefined;
    return cleanKey(await readFile(path, "utf8"));
  } catch {
    return undefined;
  }
}

function cleanKey(value: string): string | undefined {
  const trimmed = value.replace(/^\uFEFF/u, "").trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function anyConfigured(keys: Readonly<Record<string, LicensePublicJwk>>): boolean {
  for (const jwk of Object.values(keys)) {
    if (isConfigured(jwk)) return true;
  }
  return false;
}

function isConfigured(jwk: LicensePublicJwk | undefined): boolean {
  if (!jwk || jwk.kty !== "OKP" || jwk.crv !== "Ed25519") return false;
  const x = jwk.x.trim();
  return x.length > 0 && x !== LICENSE_PUBLIC_KEY_PLACEHOLDER;
}

async function verifyOffline(
  token: string,
  keys: Readonly<Record<string, LicensePublicJwk>>,
  nowMs: number,
): Promise<LicenseStatus> {
  const parsed = parseToken(token);
  if (!parsed.ok) return baseResult("invalid", "malformed");

  const selected = await selectKey(parsed.payload.kid, keys);
  if (!selected.ok) return baseResult(selected.state, selected.reason);

  const signatureOk = await verifySignature(selected.jwk, parsed.segment, parsed.signature);
  if (signatureOk === "unconfigured") return baseResult("unconfigured", "unconfigured");
  if (signatureOk === "bad") return baseResult("invalid", "bad_signature");

  const expiresMs = Date.parse(parsed.payload.expires);
  if (!Number.isFinite(expiresMs)) return baseResult("invalid", "malformed");
  if (expiresMs <= nowMs) return baseResult("expired", "expired", parsed.payload);
  return baseResult("valid", undefined, parsed.payload);
}

function parseToken(
  token: string,
): { ok: true; segment: string; signature: Uint8Array; payload: LicensePayload } | { ok: false } {
  const dot = token.indexOf(".");
  if (dot <= 0 || dot !== token.lastIndexOf(".")) return { ok: false };
  const segment = token.slice(0, dot);
  const signatureSegment = token.slice(dot + 1);
  if (!segment || !signatureSegment) return { ok: false };

  let signature: Uint8Array;
  let payloadBytes: Uint8Array;
  try {
    signature = bytesFromBase64(signatureSegment);
    payloadBytes = bytesFromBase64(segment);
  } catch {
    return { ok: false };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(textDecoder.decode(payloadBytes));
  } catch {
    return { ok: false };
  }
  const payload = asPayload(parsed);
  if (!payload) return { ok: false };
  return { ok: true, segment, signature, payload };
}

function asPayload(value: unknown): LicensePayload | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (
    typeof record.lid !== "string" ||
    typeof record.email !== "string" ||
    typeof record.company !== "string" ||
    typeof record.plan !== "string" ||
    record.product !== 1 ||
    record.seats !== 1 ||
    typeof record.issued !== "string" ||
    typeof record.expires !== "string" ||
    typeof record.sub !== "string"
  ) {
    return undefined;
  }
  if ("kid" in record && (typeof record.kid !== "string" || record.kid.length === 0)) return undefined;
  const payload: LicensePayload = {
    lid: record.lid,
    email: record.email,
    company: record.company,
    plan: record.plan,
    product: 1,
    seats: 1,
    issued: record.issued,
    expires: record.expires,
    sub: record.sub,
  };
  if (typeof record.kid === "string") payload.kid = record.kid;
  return payload;
}

/** RFC 7638 thumbprint: base64url(SHA-256) of the lexicographic Ed25519 public JWK. */
export async function signingKeyId(x: string): Promise<string> {
  const canonical = JSON.stringify({ crv: "Ed25519", kty: "OKP", x });
  const digest = new Uint8Array(await subtle.digest("SHA-256", textEncoder.encode(canonical)));
  return Buffer.from(digest).toString("base64url");
}

async function selectKey(
  kid: string | undefined,
  keys: Readonly<Record<string, LicensePublicJwk>>,
): Promise<{ ok: true; jwk: LicensePublicJwk } | { ok: false; state: "invalid" | "unconfigured"; reason: "unknown_kid" | "unconfigured" }> {
  if (!kid) {
    const fallback = keys[DEFAULT_LICENSE_KEY_ID];
    if (!fallback) return { ok: false, state: "invalid", reason: "unknown_kid" };
    if (!isConfigured(fallback)) return { ok: false, state: "unconfigured", reason: "unconfigured" };
    return { ok: true, jwk: fallback };
  }

  const named = keys[kid];
  if (named) {
    if (!isConfigured(named)) return { ok: false, state: "unconfigured", reason: "unconfigured" };
    return { ok: true, jwk: named };
  }

  for (const jwk of Object.values(keys)) {
    if (!isConfigured(jwk)) continue;
    if ((await signingKeyId(jwk.x)) === kid) return { ok: true, jwk };
  }
  return { ok: false, state: "invalid", reason: "unknown_kid" };
}

async function verifySignature(
  jwk: LicensePublicJwk,
  segment: string,
  signature: Uint8Array,
): Promise<"ok" | "bad" | "unconfigured"> {
  let key: webcrypto.CryptoKey;
  try {
    key = await subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x: jwk.x }, { name: "Ed25519" }, false, ["verify"]);
  } catch {
    return "unconfigured";
  }
  try {
    // The signed bytes are the UTF-8 of the first segment, not the decoded JSON.
    const ok = await subtle.verify({ name: "Ed25519" }, key, Uint8Array.from(signature), textEncoder.encode(segment));
    return ok ? "ok" : "bad";
  } catch {
    return "bad";
  }
}

function bytesFromBase64(input: string): Uint8Array {
  const trimmed = input
    .trim()
    .replace(/-----(BEGIN|END) [^-]+-----/gu, "")
    .replace(/\s+/gu, "");
  if (!trimmed || !/^[A-Za-z0-9_-]+$/u.test(trimmed)) throw new Error("bad base64url");
  const padLength = trimmed.length % 4 === 0 ? 0 : 4 - (trimmed.length % 4);
  const base64 = trimmed.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat(padLength);
  const decoded = Buffer.from(base64, "base64");
  if (decoded.length === 0) throw new Error("bad base64url");
  return Uint8Array.from(decoded);
}

function baseResult(state: LicenseState, reason: LicenseFailureReason | undefined, payload?: LicensePayload): LicenseStatus {
  const who = payload ? displayWho(payload) : undefined;
  const status: LicenseStatus = {
    state,
    message: messageFor(state, payload),
    exitCode: exitCodeFor(state),
  };
  if (reason) status.reason = reason;
  if (payload && who) {
    status.licensedTo = who;
    status.plan = payload.plan;
    status.expires = payload.expires;
    status.payload = payload;
  }
  return status;
}

function messageFor(state: LicenseState, payload: LicensePayload | undefined): string {
  switch (state) {
    case "valid":
      return payload ? formatLicensed(payload) : "Invalid or expired license key";
    case "missing":
      return "No commercial license found (open-source AGPLv3 use is free)";
    case "unconfigured":
      return "license verification not configured";
    case "invalid":
    case "expired":
      return "Invalid or expired license key";
    default: {
      const neverState: never = state;
      return neverState;
    }
  }
}

function formatLicensed(payload: LicensePayload): string {
  const who = displayWho(payload);
  const until = formatValidUntil(payload.expires);
  if (oneLine(payload.plan) === COMMUNITY_LICENSE_PLAN) {
    return `Community license: ${who} · valid until ${until}`;
  }
  return `Licensed to ${who} · ${oneLine(payload.plan)} · valid until ${until}`;
}

function displayWho(payload: LicensePayload): string {
  return oneLine(payload.company) || oneLine(payload.email) || "unknown";
}

function oneLine(value: string): string {
  return value.replace(/[\r\n]+/gu, " ").trim();
}

function formatValidUntil(expires: string): string {
  const ms = Date.parse(expires);
  if (!Number.isFinite(ms)) return oneLine(expires);
  return new Date(ms).toISOString().slice(0, 10);
}

function exitCodeFor(state: LicenseState): 0 | 1 {
  switch (state) {
    case "missing":
    case "unconfigured":
    case "valid":
      return 0;
    case "invalid":
    case "expired":
      return 1;
    default: {
      const neverState: never = state;
      return neverState;
    }
  }
}

async function maybeOnline(options: LicenseStatusOptions, token: string): Promise<LicenseOnline | undefined> {
  if (options.online !== true) return undefined;
  if (token.length > MAX_TOKEN_LENGTH) return { status: "unavailable" };
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const url = options.verifyUrl ?? LICENSE_VERIFY_URL;
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({ key: token }),
      redirect: "error",
      signal: AbortSignal.timeout(ONLINE_TIMEOUT_MS),
    });
    const text = await response.text();
    if (!response.ok || text.length > MAX_TOKEN_LENGTH) return { status: "unavailable" };
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return { status: "unavailable" };
    }
    return readOnline(body);
  } catch {
    return { status: "unavailable" };
  }
}

function readOnline(body: unknown): LicenseOnline {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { status: "unavailable" };
  const record = body as Record<string, unknown>;
  const status = onlineStatus(record.status);
  if (!status) return { status: "unavailable" };
  const online: LicenseOnline = { status };
  if (typeof record.valid === "boolean") online.valid = record.valid;
  if (typeof record.plan === "string") online.plan = record.plan;
  if (typeof record.email === "string") online.email = record.email;
  if (typeof record.company === "string") online.company = record.company;
  if (typeof record.expires === "string") online.expires = record.expires;
  return online;
}

function onlineStatus(status: unknown): Exclude<LicenseOnlineStatus, "unavailable"> | undefined {
  switch (status) {
    case "active":
    case "past_due":
    case "canceled":
    case "unknown":
      return status;
    default:
      return undefined;
  }
}

function finish(
  status: LicenseStatus,
  requested: boolean,
  online: LicenseOnline | undefined,
): LicenseStatus {
  if (!requested || !online) return status;
  return {
    ...status,
    message: status.message + onlineSuffix(online.status),
    online,
  };
}

function onlineSuffix(status: LicenseOnlineStatus): string {
  switch (status) {
    case "active":
    case "past_due":
    case "canceled":
    case "unknown":
      return ` · ${status}`;
    case "unavailable":
      return " · online status unavailable";
    default: {
      const neverStatus: never = status;
      return neverStatus;
    }
  }
}
