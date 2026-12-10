import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { webcrypto } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import {
  DEFAULT_LICENSE_KEY_ID,
  LICENSE_PUBLIC_KEY_PLACEHOLDER,
  LICENSE_PUBLIC_KEYS,
  LICENSE_VERIFY_URL,
  licenseFilePath,
  licenseStatus,
  signingKeyId,
  type LicensePayload,
  type LicensePublicJwk,
  type LicenseStatusOptions,
} from "../src/index.js";

const subtle = webcrypto.subtle;
const NOW = Date.parse("2026-12-09T00:00:00.000Z");
const EXPIRES = "2030-01-15T00:00:00.000Z";

const payload: LicensePayload = {
  lid: "lic_test",
  email: "ada@example.com",
  company: "Example Legal AI",
  plan: "commercial",
  product: 1,
  seats: 1,
  issued: "2026-12-09T00:00:00.000Z",
  expires: EXPIRES,
  sub: "sub_test",
};

let emptyHome = "";
let defaultPrivate: webcrypto.CryptoKey;
let defaultX = "";
let rotatedPrivate: webcrypto.CryptoKey;
let rotatedX = "";

beforeAll(async () => {
  emptyHome = await mkdtemp(join(tmpdir(), "mergeclause-license-home-"));
  const primary = await generateKeyPair();
  const rotated = await generateKeyPair();
  defaultPrivate = primary.privateKey;
  defaultX = primary.x;
  rotatedPrivate = rotated.privateKey;
  rotatedX = rotated.x;
});

describe("commercial license", () => {
  it("accepts a token signed the way the landing worker signs", async () => {
    const token = await signLicense(defaultPrivate, payload);
    expect(token.split(".")).toHaveLength(2);
    const status = await check({ key: token });
    expect(status).toMatchObject({
      state: "valid",
      exitCode: 0,
      message: "Licensed to Example Legal AI · commercial · valid until 2030-01-15",
      licensedTo: "Example Legal AI",
      plan: "commercial",
      expires: EXPIRES,
    });
    expect(status.payload).toEqual(payload);
    expect(status.online).toBeUndefined();
    expect(status.reason).toBeUndefined();
  });

  it("accepts plan community and prints Community license: <org>", async () => {
    const community = { ...payload, plan: "community", company: "Small Co" };
    const token = await signLicense(defaultPrivate, community);
    const status = await check({ key: token });
    expect(status).toMatchObject({
      state: "valid",
      exitCode: 0,
      message: "Community license: Small Co · valid until 2030-01-15",
      licensedTo: "Small Co",
      plan: "community",
      expires: EXPIRES,
    });
    expect(status.payload).toEqual(community);
    expect(status.reason).toBeUndefined();

    const byEmail = await check({
      key: await signLicense(defaultPrivate, { ...community, company: "  " }),
    });
    expect(byEmail.message).toBe("Community license: ada@example.com · valid until 2030-01-15");
    expect(byEmail.plan).toBe("community");

    const expired = await check({ key: token, now: Date.parse(EXPIRES) });
    expect(expired).toMatchObject({
      state: "expired",
      reason: "expired",
      exitCode: 1,
      message: "Invalid or expired license key",
    });

    const active = await check({
      key: token,
      online: true,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            valid: true,
            status: "active",
            plan: "community",
            email: community.email,
            company: community.company,
            expires: EXPIRES,
          }),
          { status: 200 },
        ),
    });
    expect(active.exitCode).toBe(0);
    expect(active.message).toBe("Community license: Small Co · valid until 2030-01-15 · active");
    expect(active.online).toMatchObject({ status: "active", plan: "community", valid: true });
  });

  it("keeps the existing label for paid plans", async () => {
    for (const plan of ["commercial", "monthly", "annual"]) {
      const status = await check({ key: await signLicense(defaultPrivate, { ...payload, plan }) });
      expect(status.state).toBe("valid");
      expect(status.exitCode).toBe(0);
      expect(status.plan).toBe(plan);
      expect(status.message).toBe(`Licensed to Example Legal AI · ${plan} · valid until 2030-01-15`);
    }

    const near = await check({ key: await signLicense(defaultPrivate, { ...payload, plan: "Community" }) });
    expect(near.plan).toBe("Community");
    expect(near.message).toBe("Licensed to Example Legal AI · Community · valid until 2030-01-15");
  });

  it("uses email when company is blank", async () => {
    const token = await signLicense(defaultPrivate, { ...payload, company: "  " });
    const status = await check({ key: token });
    expect(status.message).toBe("Licensed to ada@example.com · commercial · valid until 2030-01-15");
  });

  it("rejects an expired token, including one that expires at the current instant", async () => {
    const token = await signLicense(defaultPrivate, payload);
    const expired = await check({ key: token, now: Date.parse(EXPIRES) });
    expect(expired).toMatchObject({
      state: "expired",
      reason: "expired",
      exitCode: 1,
      message: "Invalid or expired license key",
    });
    expect(expired.payload?.sub).toBe("sub_test");
    const stillValid = await check({ key: token, now: Date.parse(EXPIRES) - 1 });
    expect(stillValid.state).toBe("valid");
    expect(stillValid.exitCode).toBe(0);
  });

  it("rejects a bad signature and a signature over the raw JSON", async () => {
    const token = await signLicense(defaultPrivate, payload);
    const [segment, signature] = token.split(".");
    const bytes = Buffer.from(signature!, "base64url");
    bytes[0] = (bytes[0] ?? 0) ^ 0xff;
    const tampered = `${segment}.${bytes.toString("base64url")}`;
    const bad = await check({ key: tampered });
    expect(bad).toMatchObject({
      state: "invalid",
      reason: "bad_signature",
      exitCode: 1,
      message: "Invalid or expired license key",
    });
    expect(bad.payload).toBeUndefined();

    const json = JSON.stringify(canonical(payload));
    const rawSegment = Buffer.from(json, "utf8").toString("base64url");
    const rawSignature = new Uint8Array(await subtle.sign({ name: "Ed25519" }, defaultPrivate, new TextEncoder().encode(json)));
    const rawToken = `${rawSegment}.${Buffer.from(rawSignature).toString("base64url")}`;
    const raw = await check({ key: rawToken });
    expect(raw.reason).toBe("bad_signature");
  });

  it("rejects an unknown kid and does not try every embedded key", async () => {
    const unknown = await check({ key: await signLicense(defaultPrivate, { ...payload, kid: "rotated-2099" }) });
    expect(unknown).toMatchObject({
      state: "invalid",
      reason: "unknown_kid",
      exitCode: 1,
      message: "Invalid or expired license key",
    });

    const keys = {
      [DEFAULT_LICENSE_KEY_ID]: publicJwk(defaultX),
      "2026": publicJwk(rotatedX),
    };
    const rotated = await check({ key: await signLicense(rotatedPrivate, { ...payload, kid: "2026" }), keys });
    expect(rotated.state).toBe("valid");
    expect(rotated.payload?.kid).toBe("2026");

    const wrongKey = await check({ key: await signLicense(rotatedPrivate, payload), keys });
    expect(wrongKey.reason).toBe("bad_signature");
  });

  it("maps a thumbprint kid onto the pasted public key", async () => {
    expect(await signingKeyId("11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo")).toBe(
      "kPrK_qmxVWaYVA9wwBF6Iuo3vVzz7TxHCTwXBygrS4k",
    );
    const kid = await signingKeyId(defaultX);
    const token = await signLicense(defaultPrivate, { ...payload, kid });
    const segment = token.split(".")[0] ?? "";
    expect(Buffer.from(segment, "base64url").toString("utf8").startsWith(`{"kid":"${kid}"`)).toBe(true);

    const pasted = { [DEFAULT_LICENSE_KEY_ID]: publicJwk(defaultX) };
    const status = await check({ key: token, keys: pasted });
    expect(status.state).toBe("valid");
    expect(status.exitCode).toBe(0);
    expect(status.payload?.kid).toBe(kid);
    expect(Object.keys(pasted)).not.toContain(kid);

    const withoutKid = await check({ key: await signLicense(defaultPrivate, payload), keys: pasted });
    expect(withoutKid.state).toBe("valid");
    expect(withoutKid.payload?.kid).toBeUndefined();
  });

  it("reports no key without reading the network", async () => {
    let calls = 0;
    const status = await check({
      online: true,
      fetchImpl: async () => {
        calls += 1;
        throw new Error("phone home");
      },
    });
    expect(calls).toBe(0);
    expect(status).toMatchObject({
      state: "missing",
      reason: "missing",
      exitCode: 0,
      message: "No commercial license found (open-source AGPLv3 use is free)",
    });
    expect(status.online).toBeUndefined();
  });

  it("reads the XDG config file, then lets MERGECLAUSE_LICENSE override it", async () => {
    const xdg = await mkdtemp(join(tmpdir(), "mergeclause-license-xdg-"));
    const home = await mkdtemp(join(tmpdir(), "mergeclause-license-realhome-"));
    const valid = await signLicense(defaultPrivate, payload);
    const expired = await signLicense(defaultPrivate, { ...payload, expires: "2020-01-01T00:00:00.000Z" });
    await writeLicense(xdg, valid);
    await writeLicense(join(home, ".config"), expired);

    expect(licenseFilePath({ XDG_CONFIG_HOME: xdg }, home)).toBe(join(xdg, "mergeclause", "license"));
    const fromFile = await check({
      env: { XDG_CONFIG_HOME: xdg },
      home,
      keys: { [DEFAULT_LICENSE_KEY_ID]: publicJwk(defaultX) },
    });
    expect(fromFile.state).toBe("valid");

    const fromEnv = await check({
      env: { XDG_CONFIG_HOME: xdg, MERGECLAUSE_LICENSE: expired },
      home,
    });
    expect(fromEnv.state).toBe("expired");

    const fromHome = await check({ env: {}, home });
    expect(fromHome.state).toBe("expired");
    await writeLicense(join(home, ".config"), `${valid}\n`);
    const homeFile = await check({ env: {}, home });
    expect(homeFile.state).toBe("valid");
  });

  it("reports license verification not configured for a placeholder public key", async () => {
    const token = await signLicense(defaultPrivate, payload);
    const placeholder: Record<string, LicensePublicJwk> = {
      [DEFAULT_LICENSE_KEY_ID]: {
        kty: "OKP",
        crv: "Ed25519",
        x: LICENSE_PUBLIC_KEY_PLACEHOLDER,
      },
    };
    const status = await check({ key: token, keys: placeholder });
    expect(status).toMatchObject({
      state: "unconfigured",
      reason: "unconfigured",
      exitCode: 0,
      message: "license verification not configured",
    });
  });

  it("ships a real Ed25519 public key and its thumbprint", async () => {
    const shipped = LICENSE_PUBLIC_KEYS[DEFAULT_LICENSE_KEY_ID];
    expect(shipped).toEqual({
      kty: "OKP",
      crv: "Ed25519",
      x: "xb9pBSbqhdY8LAwewOdUYl5YyUWjmN9ijJcnFJ2PfVw",
    });
    expect(shipped?.x).not.toBe(LICENSE_PUBLIC_KEY_PLACEHOLDER);
    const thumbprint = "bKl4XEmK7Suk8LGcHCyX0fhd_UFs0dPqOuFCCNUPBIY";
    expect(await signingKeyId(shipped?.x ?? "")).toBe(thumbprint);
    expect(Object.keys(LICENSE_PUBLIC_KEYS)).toEqual([DEFAULT_LICENSE_KEY_ID]);
    expect(defaultX).not.toBe(shipped?.x);
    expect(rotatedX).not.toBe(shipped?.x);
    expect(Object.values(LICENSE_PUBLIC_KEYS).map((jwk) => jwk.x)).not.toContain(defaultX);
    expect(Object.values(LICENSE_PUBLIC_KEYS).map((jwk) => jwk.x)).not.toContain(rotatedX);

    const token = await signLicense(defaultPrivate, { ...payload, kid: thumbprint });
    const selected = await licenseStatus({ key: token, env: {}, home: emptyHome, now: NOW });
    expect(selected).toMatchObject({
      state: "invalid",
      reason: "bad_signature",
      exitCode: 1,
    });
  });

  it("POSTs the key for subscription status and stays quiet when offline", async () => {
    const token = await signLicense(defaultPrivate, payload);
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const active = await check({
      key: token,
      online: true,
      fetchImpl: async (input, init) => {
        calls.push({ url: String(input), init });
        return new Response(JSON.stringify({ status: "active" }), { status: 200, headers: { "content-type": "application/json" } });
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(LICENSE_VERIFY_URL);
    expect(calls[0]?.init?.method).toBe("POST");
    expect(calls[0]?.init?.redirect).toBe("error");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ key: token });
    const headers = new Headers(calls[0]?.init?.headers);
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get("authorization")).toBeNull();
    expect(active.exitCode).toBe(0);
    expect(active.message).toBe("Licensed to Example Legal AI · commercial · valid until 2030-01-15 · active");
    expect(active.online).toEqual({ status: "active" });

    const canceled = await check({
      key: token,
      online: true,
      fetchImpl: async () => new Response(JSON.stringify({ status: "canceled" }), { status: 200 }),
    });
    expect(canceled.message).toContain("· canceled");
    expect(canceled.exitCode).toBe(0);

    const pastDue = await check({
      key: token,
      online: true,
      fetchImpl: async () => new Response(JSON.stringify({ status: "past_due" }), { status: 200 }),
    });
    expect(pastDue.online).toEqual({ status: "past_due" });

    const offline = await check({
      key: token,
      online: true,
      fetchImpl: async () => {
        throw new Error("offline");
      },
    });
    expect(offline.state).toBe("valid");
    expect(offline.exitCode).toBe(0);
    expect(offline.message).toBe(
      "Licensed to Example Legal AI · commercial · valid until 2030-01-15 · online status unavailable",
    );
    expect(offline.online).toEqual({ status: "unavailable" });

    const legacy = await check({
      key: token,
      online: true,
      fetchImpl: async () => new Response(JSON.stringify({ ok: true, payload }), { status: 200 }),
    });
    expect(legacy.online).toEqual({ status: "unavailable" });

    let callsWhenLocal = 0;
    const localOnly = await check({
      key: token,
      fetchImpl: async () => {
        callsWhenLocal += 1;
        throw new Error("phone home");
      },
    });
    expect(callsWhenLocal).toBe(0);
    expect(localOnly.message).toBe("Licensed to Example Legal AI · commercial · valid until 2030-01-15");
  });

  it("parses the verify response, including a canceled key", async () => {
    const token = await signLicense(defaultPrivate, payload);
    const canceledBody = {
      valid: false,
      status: "canceled",
      plan: "commercial",
      email: "ada@example.com",
      company: "Example Legal AI",
      expires: EXPIRES,
    };
    const canceled = await check({
      key: token,
      online: true,
      fetchImpl: async () => new Response(JSON.stringify(canceledBody), { status: 200 }),
    });
    expect(canceled.state).toBe("valid");
    expect(canceled.exitCode).toBe(0);
    expect(canceled.message).toBe("Licensed to Example Legal AI · commercial · valid until 2030-01-15 · canceled");
    expect(canceled.online).toEqual(canceledBody);

    const activeBody = { ...canceledBody, valid: true, status: "active" };
    const active = await check({
      key: token,
      online: true,
      fetchImpl: async () => new Response(JSON.stringify(activeBody), { status: 200 }),
    });
    expect(active.online).toEqual(activeBody);

    const unknownBody = { valid: false, status: "unknown", plan: "", email: "", company: "", expires: "" };
    const unknown = await check({
      key: token,
      online: true,
      fetchImpl: async () => new Response(JSON.stringify(unknownBody), { status: 200 }),
    });
    expect(unknown.online).toEqual(unknownBody);
    expect(unknown.message.endsWith(" · unknown")).toBe(true);

    const rejected = await check({
      key: token,
      online: true,
      fetchImpl: async () => new Response(JSON.stringify({ error: "method_not_allowed" }), { status: 405 }),
    });
    expect(rejected.online).toEqual({ status: "unavailable" });
    expect(rejected.exitCode).toBe(0);
  });
});

function check(extra: LicenseStatusOptions = {}) {
  return licenseStatus({
    env: {},
    home: emptyHome,
    now: NOW,
    keys: { [DEFAULT_LICENSE_KEY_ID]: publicJwk(defaultX) },
    ...extra,
  });
}

function publicJwk(x: string): LicensePublicJwk {
  return { kty: "OKP", crv: "Ed25519", x };
}

function canonical(body: LicensePayload): LicensePayload {
  const encoded: LicensePayload = {
    lid: body.lid,
    email: body.email,
    company: body.company,
    plan: body.plan,
    product: 1,
    seats: 1,
    issued: body.issued,
    expires: body.expires,
    sub: body.sub,
  };
  if (!body.kid) return encoded;
  return { kid: body.kid, ...encoded };
}

async function signLicense(privateKey: webcrypto.CryptoKey, body: LicensePayload): Promise<string> {
  const json = JSON.stringify(canonical(body));
  const segment = Buffer.from(json, "utf8").toString("base64url");
  const signature = new Uint8Array(await subtle.sign({ name: "Ed25519" }, privateKey, new TextEncoder().encode(segment)));
  return `${segment}.${Buffer.from(signature).toString("base64url")}`;
}

async function generateKeyPair(): Promise<{ privateKey: webcrypto.CryptoKey; x: string }> {
  const pair = await subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  if (!("privateKey" in pair)) throw new Error("Ed25519 generation did not return a key pair");
  const exported = await subtle.exportKey("jwk", pair.publicKey);
  if (!exported.x) throw new Error("public JWK is missing x");
  return { privateKey: pair.privateKey, x: exported.x };
}

async function writeLicense(configHome: string, token: string): Promise<void> {
  const folder = join(configHome, "mergeclause");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "license"), token, "utf8");
}
