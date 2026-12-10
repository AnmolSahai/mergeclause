import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index.js";
import { planForStripeStatus, utcYearMonth } from "../src/hosted/plan.js";
import oracle from "./oracle/cases.json";

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;
const ORIGIN = "https://mcp.mergeclause.com";
const RESOURCE = `${ORIGIN}/mcp`;
const BILLING = "Bearer test-billing-secret";

const mcpHeaders = {
  accept: "application/json, text/event-stream",
  "content-type": "application/json",
  "mcp-protocol-version": "2025-11-25",
};

function database(): D1Database {
  const candidate = env as Env & { HOSTED_DB?: D1Database };
  if (!candidate.HOSTED_DB) throw new Error("HOSTED_DB missing");
  return candidate.HOSTED_DB;
}

async function call(path: string, init?: RequestInit): Promise<Response> {
  const ctx = createExecutionContext();
  const request = new IncomingRequest(`${ORIGIN}${path}`, {
    method: init?.method ?? "GET",
    headers: init?.headers,
    body: init?.body,
  });
  const response = await worker.fetch(request, env, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

async function createFree(email: string): Promise<{ accountId: string; apiKey: string; plan: string; limit: number }> {
  const response = await call("/internal/accounts", {
    method: "POST",
    headers: { authorization: BILLING, "content-type": "application/json" },
    body: JSON.stringify({ email }),
  });
  const text = await response.text();
  expect(response.status, text).toBe(201);
  return JSON.parse(text) as { accountId: string; apiKey: string; plan: string; limit: number };
}

function toolCall(id: number, name: string, args: Record<string, unknown> = {}): string {
  return JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
}

async function mcp(authorization: string, body: string): Promise<{ status: number; json: Record<string, unknown>; remaining: string | null }> {
  const response = await call("/mcp", {
    method: "POST",
    headers: { ...mcpHeaders, authorization },
    body,
  });
  const text = await response.text();
  return {
    status: response.status,
    json: JSON.parse(text) as Record<string, unknown>,
    remaining: response.headers.get("x-mergeclause-calls-remaining"),
  };
}

async function setCalls(accountId: string, calls: number, month = utcYearMonth(new Date())): Promise<void> {
  await database()
    .prepare(
      `INSERT INTO usage_monthly (account_id, year_month, calls) VALUES (?, ?, ?)
       ON CONFLICT (account_id, year_month) DO UPDATE SET calls = excluded.calls`,
    )
    .bind(accountId, month, calls)
    .run();
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");
}

async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const verifier = base64Url(bytes);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64Url(new Uint8Array(digest)) };
}

function cookieHeader(response: Response): string {
  const listed = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const pairs = listed.map((cookie) => cookie.split(";")[0] ?? "").filter((cookie) => cookie.length > 0);
  if (pairs.length > 0) return pairs.join("; ");
  const single = response.headers.get("set-cookie");
  return single ? (single.split(";")[0] ?? "") : "";
}

describe("hosted plan math", () => {
  it("keeps past_due paid and treats unknown statuses as free", () => {
    expect(planForStripeStatus("active")).toBe("paid");
    expect(planForStripeStatus("trialing")).toBe("paid");
    expect(planForStripeStatus("past_due")).toBe("paid");
    expect(planForStripeStatus("canceled")).toBe("free");
    expect(planForStripeStatus("paused")).toBe("free");
    expect(planForStripeStatus("nope")).toBe("free");
    expect(utcYearMonth(new Date(Date.UTC(2026, 11, 31, 23, 59)))).toBe("2026-12");
    expect(utcYearMonth(new Date(Date.UTC(2027, 0, 1)))).toBe("2027-01");
  });
});

describe("hosted MCP", () => {
  it("answers health, hides the unmetered HTTP API, and challenges anonymous MCP clients", async () => {
    const health = await call("/health");
    expect(await health.json()).toEqual({ ok: true });
    const diff = await call("/diff", { method: "POST" });
    expect(diff.status).toBe(404);
    const open = await call("/mcp", { method: "POST", headers: mcpHeaders, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) });
    expect(open.status).toBe(401);
    const challenge = open.headers.get("www-authenticate") ?? "";
    expect(challenge).toContain("resource_metadata=");
    expect(challenge).toContain("/.well-known/oauth-protected-resource/mcp");
    const metadataUrl = /resource_metadata="([^"]+)"/u.exec(challenge)?.[1];
    expect(metadataUrl).toBe(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`);
    const metadata = await call(new URL(metadataUrl ?? "").pathname);
    expect(metadata.status).toBe(200);
    const document = (await metadata.json()) as { resource: string; authorization_servers: string[] };
    expect(document.resource).toBe(RESOURCE);
    expect(document.authorization_servers[0]).toBe(ORIGIN);
    const authorization = await call("/.well-known/oauth-authorization-server");
    const server = (await authorization.json()) as { registration_endpoint: string; code_challenge_methods_supported: string[] };
    expect(server.registration_endpoint).toBe(`${ORIGIN}/oauth/register`);
    expect(server.code_challenge_methods_supported).toContain("S256");
  });

  it("rejects a shared self-host token and a bad API key", async () => {
    const shared = await mcp("Bearer test-token", toolCall(1, "usage"));
    expect(shared.status).toBe(401);
    const bad = await mcp("Bearer mc_live_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", toolCall(1, "usage"));
    expect(bad.status).toBe(401);
    const missing = await call("/internal/accounts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "a@example.com" }) });
    expect(missing.status).toBe(401);
  });

  it("meters tool calls, skips usage, and stops at the free cap", async () => {
    const email = `free-${crypto.randomUUID()}@example.com`;
    const account = await createFree(email);
    expect(account.plan).toBe("free");
    expect(account.limit).toBe(50);
    const again = await call("/internal/accounts", {
      method: "POST",
      headers: { authorization: BILLING, "content-type": "application/json" },
      body: JSON.stringify({ email }),
    });
    expect(again.status).toBe(409);

    const auth = `Bearer ${account.apiKey}`;
    const listed = await mcp(auth, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    expect(listed.status).toBe(200);
    const tools = (listed.json.result as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name);
    expect(tools).toContain("usage");
    expect(tools).not.toContain("doc_clause_blame");
    expect(listed.remaining).toBe("50");

    const diff = await mcp(
      auth,
      toolCall(2, "doc_semantic_diff", {
        leftBase64: oracle.case02.leftBase64,
        leftName: oracle.case02.leftName,
        rightBase64: oracle.case02.rightBase64,
        rightName: oracle.case02.rightName,
      }),
    );
    expect(diff.status).toBe(200);
    const diffText = JSON.stringify(diff.json);
    expect(diffText).toContain("NEGATION_FLIP");
    expect(diff.remaining).toBe("49");

    const probe = await mcp(auth, toolCall(3, "not-a-tool"));
    expect(probe.status).toBe(200);
    expect(probe.remaining).toBe("48");

    const before = await mcp(auth, toolCall(4, "usage"));
    expect(before.remaining).toBe("48");
    const report = JSON.parse(((before.json.result as { content: Array<{ text: string }> }).content[0]?.text ?? "").split("\n\n")[1] ?? "{}") as { used: number };
    expect(report.used).toBe(2);
    const after = await mcp(auth, toolCall(5, "usage"));
    const afterReport = JSON.parse(((after.json.result as { content: Array<{ text: string }> }).content[0]?.text ?? "").split("\n\n")[1] ?? "{}") as { used: number };
    expect(afterReport.used).toBe(2);

    await setCalls(account.accountId, 50);
    const blocked = await mcp(
      auth,
      toolCall(6, "doc_semantic_diff", {
        leftBase64: oracle.case02.leftBase64,
        leftName: oracle.case02.leftName,
        rightBase64: oracle.case02.rightBase64,
        rightName: oracle.case02.rightName,
      }),
    );
    expect(blocked.status).toBe(200);
    const blockedResult = blocked.json.result as { isError: boolean; content: Array<{ text: string }> };
    expect(blockedResult.isError).toBe(true);
    expect(blockedResult.content[0]?.text).toContain("50/50");
    expect(blockedResult.content[0]?.text).toContain("free");
    expect(blockedResult.content[0]?.text).not.toContain("NEGATION_FLIP");
    expect(blocked.remaining).toBe("0");

    const otherHost = createExecutionContext();
    const foreign = await worker.fetch(
      new IncomingRequest("https://evil.example/mcp", { method: "POST", headers: { ...mcpHeaders, authorization: auth }, body: toolCall(7, "usage") }),
      env,
      otherHost,
    );
    await waitOnExecutionContext(otherHost);
    expect(foreign.status).toBe(401);
  });

  it("marks an account paid from the billing contract and enforces 1000", async () => {
    const email = `paid-${crypto.randomUUID()}@example.com`;
    const first = await call("/internal/billing", {
      method: "POST",
      headers: { authorization: BILLING, "content-type": "application/json" },
      body: JSON.stringify({
        email,
        stripeCustomerId: "cus_hosted123",
        stripeSubscriptionId: "sub_hosted123",
        stripeStatus: "active",
        stripeEventId: `evt_${crypto.randomUUID().replace(/-/gu, "")}`,
        stripeEventType: "checkout.session.completed",
      }),
    });
    const createdText = await first.text();
    expect(first.status, createdText).toBe(200);
    const created = JSON.parse(createdText) as { accountId: string; apiKey?: string; plan: string; limit: number; created: boolean; duplicate: boolean };
    expect(created.plan).toBe("paid");
    expect(created.limit).toBe(1000);
    expect(created.created).toBe(true);
    expect(created.apiKey).toMatch(/^mc_live_/u);
    const eventId = `evt_${crypto.randomUUID().replace(/-/gu, "")}`;
    const pastDue = await call("/internal/billing", {
      method: "POST",
      headers: { authorization: BILLING, "content-type": "application/json" },
      body: JSON.stringify({
        email,
        stripeCustomerId: "cus_hosted123",
        stripeSubscriptionId: "sub_hosted123",
        stripeStatus: "past_due",
        stripeEventId: eventId,
        stripeEventType: "customer.subscription.updated",
      }),
    });
    const pastDueBody = (await pastDue.json()) as { plan: string; duplicate: boolean; apiKey?: string };
    expect(pastDueBody.plan).toBe("paid");
    expect(pastDueBody.duplicate).toBe(false);
    expect(pastDueBody.apiKey).toBeUndefined();
    const duplicate = await call("/internal/billing", {
      method: "POST",
      headers: { authorization: BILLING, "content-type": "application/json" },
      body: JSON.stringify({
        email,
        stripeCustomerId: "cus_hosted123",
        stripeSubscriptionId: "sub_hosted123",
        stripeStatus: "canceled",
        stripeEventId: eventId,
        stripeEventType: "customer.subscription.updated",
      }),
    });
    const duplicateBody = (await duplicate.json()) as { plan: string; duplicate: boolean; apiKey?: string };
    expect(duplicateBody.duplicate).toBe(true);
    expect(duplicateBody.plan).toBe("paid");
    expect(duplicateBody.apiKey).toBeUndefined();

    const auth = `Bearer ${created.apiKey}`;
    await setCalls(created.accountId, 51);
    const allowed = await mcp(auth, toolCall(1, "not-a-tool"));
    expect(allowed.remaining).toBe("948");
    await setCalls(created.accountId, 1000);
    const capped = await mcp(auth, toolCall(2, "not-a-tool"));
    const cappedResult = capped.json.result as { isError: boolean; content: Array<{ text: string }> };
    expect(cappedResult.isError).toBe(true);
    expect(cappedResult.content[0]?.text).toContain("1000/1000");
    expect(cappedResult.content[0]?.text).toContain("paid");

    const canceled = await call("/internal/billing", {
      method: "POST",
      headers: { authorization: BILLING, "content-type": "application/json" },
      body: JSON.stringify({
        email,
        stripeCustomerId: "cus_hosted123",
        stripeSubscriptionId: "sub_hosted123",
        stripeStatus: "active",
        stripeEventId: `evt_${crypto.randomUUID().replace(/-/gu, "")}`,
        stripeEventType: "customer.subscription.deleted",
      }),
    });
    const canceledBody = (await canceled.json()) as { plan: string; stripeStatus: string };
    expect(canceledBody.plan).toBe("free");
    expect(canceledBody.stripeStatus).toBe("canceled");
    const overFree = await mcp(auth, toolCall(3, "not-a-tool"));
    const overFreeResult = overFree.json.result as { isError: boolean; content: Array<{ text: string }> };
    expect(overFreeResult.isError).toBe(true);
    expect(overFreeResult.content[0]?.text).toContain("free");
  });

  it("rotates an API key and refuses to move an email onto another account", async () => {
    const firstEmail = `rotate-${crypto.randomUUID()}@example.com`;
    const secondEmail = `other-${crypto.randomUUID()}@example.com`;
    const first = await createFree(firstEmail);
    const rotated = await call("/internal/api-keys", {
      method: "POST",
      headers: { authorization: BILLING, "content-type": "application/json" },
      body: JSON.stringify({ email: firstEmail }),
    });
    const rotatedBody = (await rotated.json()) as { apiKey: string };
    expect(rotated.status).toBe(200);
    const oldKey = await mcp(`Bearer ${first.apiKey}`, toolCall(1, "usage"));
    expect(oldKey.status).toBe(401);
    const newKey = await mcp(`Bearer ${rotatedBody.apiKey}`, toolCall(1, "usage"));
    expect(newKey.status).toBe(200);

    const second = await call("/internal/billing", {
      method: "POST",
      headers: { authorization: BILLING, "content-type": "application/json" },
      body: JSON.stringify({
        email: secondEmail,
        stripeCustomerId: "cus_other123",
        stripeSubscriptionId: "sub_other123",
        stripeStatus: "active",
        stripeEventId: `evt_${crypto.randomUUID().replace(/-/gu, "")}`,
        stripeEventType: "customer.subscription.created",
      }),
    });
    expect(second.status).toBe(200);
    const clash = await call("/internal/billing", {
      method: "POST",
      headers: { authorization: BILLING, "content-type": "application/json" },
      body: JSON.stringify({
        email: firstEmail,
        stripeCustomerId: "cus_other123",
        stripeSubscriptionId: "sub_other123",
        stripeStatus: "active",
        stripeEventId: `evt_${crypto.randomUUID().replace(/-/gu, "")}`,
        stripeEventType: "customer.subscription.updated",
      }),
    });
    expect(clash.status).toBe(409);
  });

  it("connects an OAuth client with the API key and counts the resulting tool call", async () => {
    const email = `oauth-${crypto.randomUUID()}@example.com`;
    const account = await createFree(email);
    const registered = await call("/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "<img src=x onerror=alert(1)>",
        redirect_uris: ["http://127.0.0.1/callback"],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    });
    const registeredText = await registered.text();
    expect(registered.status, registeredText).toBe(201);
    const client = JSON.parse(registeredText) as { client_id: string };
    const { verifier, challenge } = await pkce();
    const query = new URLSearchParams({
      response_type: "code",
      client_id: client.client_id,
      redirect_uri: "http://127.0.0.1/callback",
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "state-1",
      scope: "mcp:tools",
      resource: RESOURCE,
    });
    const page = await call(`/authorize?${query.toString()}`);
    const html = await page.text();
    expect(page.status, html).toBe(200);
    expect(html).toContain("&lt;img");
    expect(html).not.toContain("<img");
    const handle = /name="handle" value="([^"]+)"/u.exec(html)?.[1];
    expect(handle).toBeTruthy();
    const form = new URLSearchParams();
    form.set("handle", handle ?? "");
    form.set("decision", "allow");
    form.set("apiKey", account.apiKey);
    const approved = await call(`/authorize?${query.toString()}`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        cookie: cookieHeader(page),
      },
      body: form,
    });
    const approvedLocation = approved.headers.get("location");
    expect(approved.status, approvedLocation ?? "").toBe(302);
    const code = new URL(approvedLocation ?? "http://127.0.0.1/callback").searchParams.get("code");
    expect(code).toBeTruthy();
    const tokenResponse = await call("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: code ?? "",
        redirect_uri: "http://127.0.0.1/callback",
        client_id: client.client_id,
        code_verifier: verifier,
        resource: RESOURCE,
      }),
    });
    const tokenText = await tokenResponse.text();
    expect(tokenResponse.status, tokenText).toBe(200);
    const token = JSON.parse(tokenText) as { access_token: string; token_type: string };
    expect(token.token_type.toLowerCase()).toBe("bearer");
    const called = await mcp(`Bearer ${token.access_token}`, toolCall(1, "not-a-tool"));
    expect(called.status, JSON.stringify(called.json)).toBe(200);
    expect(called.remaining).toBe("49");
    const usage = await mcp(`Bearer ${account.apiKey}`, toolCall(2, "usage"));
    const report = JSON.parse(((usage.json.result as { content: Array<{ text: string }> }).content[0]?.text ?? "").split("\n\n")[1] ?? "{}") as { used: number };
    expect(report.used).toBe(1);
  });
});
