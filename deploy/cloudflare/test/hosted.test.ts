import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index.js";
import { monthResetsAt, planForStripeStatus, utcYearMonth } from "../src/hosted/plan.js";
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

function billingFixture() {
  const suffix = crypto.randomUUID().replace(/-/gu, "");
  const email = `resubscribe-${suffix}@example.com`;
  async function bill(subscription: string, event: string, type: string, status = "active", address = email) {
    const response = await call("/internal/billing", {
      method: "POST",
      headers: { authorization: BILLING, "content-type": "application/json" },
      body: JSON.stringify({
        email: address,
        stripeCustomerId: `cus_${subscription}_${suffix}`,
        stripeSubscriptionId: `sub_${subscription}_${suffix}`,
        stripeStatus: status,
        stripeEventId: `evt_${event}_${suffix}`,
        stripeEventType: type,
      }),
    });
    expect(response.status).toBe(200);
    return response.json<{ accountId?: string; plan?: string; stripeStatus?: string; duplicate: boolean; ignored?: boolean }>();
  }
  return { suffix, email, bill };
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
    expect(probe.remaining).toBe("49");

    const before = await mcp(auth, toolCall(4, "usage"));
    expect(before.remaining).toBe("49");
    const report = JSON.parse(((before.json.result as { content: Array<{ text: string }> }).content[0]?.text ?? "").split("\n\n")[1] ?? "{}") as { used: number };
    expect(report.used).toBe(1);
    const after = await mcp(auth, toolCall(5, "usage"));
    const afterReport = JSON.parse(((after.json.result as { content: Array<{ text: string }> }).content[0]?.text ?? "").split("\n\n")[1] ?? "{}") as { used: number };
    expect(afterReport.used).toBe(1);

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
    expect(blockedResult.content[0]?.text).toContain("https://mergeclause.com/pricing/");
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
    expect(allowed.remaining).toBe("949");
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

  it("keeps a replacement subscription paid when the previous cancellation arrives late", async () => {
    const { suffix, bill } = billingFixture();
    const first = await bill("old", "first", "checkout.session.completed");
    const replacement = await bill("new", "second", "checkout.session.completed");
    expect(replacement).toMatchObject({ accountId: first.accountId, plan: "paid", created: false });

    for (const duplicate of [false, true]) {
      const late = await bill("old", "late", "customer.subscription.deleted");
      expect(late).toMatchObject({ accountId: first.accountId, plan: "paid", stripeStatus: "active", duplicate });
      expect(late).not.toHaveProperty("apiKey");
    }
    const stale = await bill("old", "stale", "checkout.session.completed");
    expect(stale).toMatchObject({ accountId: first.accountId, plan: "paid", ignored: true });
    const row = await database()
      .prepare("SELECT stripe_customer_id, stripe_subscription_id FROM accounts WHERE id = ?")
      .bind(first.accountId)
      .first();
    expect(row).toEqual({ stripe_customer_id: `cus_new_${suffix}`, stripe_subscription_id: `sub_new_${suffix}` });

    const current = await bill("new", "current", "customer.subscription.deleted");
    expect(current).toMatchObject({ plan: "free", stripeStatus: "canceled" });
  });

  it.each(["canceled", "incomplete_expired"])("keeps %s terminal across late events and resubscription", async (status) => {
    const { bill, email } = billingFixture();
    const free = await createFree(email);
    await bill("old", "first", "checkout.session.completed");
    const closed = await bill("old", "closed", "customer.subscription.updated", status);
    expect(closed).toMatchObject({ plan: "free", limit: 50, stripeStatus: status });
    for (const [event, type, duplicate] of [
      ["first", "checkout.session.completed", true],
      ["delayed", "customer.subscription.updated", false],
      ["delayed", "customer.subscription.updated", true],
      ["payment", "checkout.session.async_payment_succeeded", false],
    ] as const) {
      const stale = await bill("old", event, type);
      expect(stale).toMatchObject({ accountId: free.accountId, plan: "free", stripeStatus: status, ignored: true, duplicate });
      expect(stale).not.toHaveProperty("apiKey");
    }
    const next = await bill("new", "resubscribe", "checkout.session.async_payment_succeeded");
    expect(next).toMatchObject({ accountId: free.accountId, plan: "paid", limit: 1000 });
    const replay = await bill("old", "superseded", "customer.subscription.created");
    expect(replay).toMatchObject({ plan: "paid", ignored: true });
    const ended = await bill("new", "ended", "customer.subscription.deleted");
    expect(ended).toMatchObject({ plan: "free", stripeStatus: "canceled" });
  });

  it("never creates accounts or keys when cancellation arrives before checkout", async () => {
    const { bill, email } = billingFixture();
    const before = await database().prepare("SELECT COUNT(*) AS n FROM api_keys").first();
    const canceled = await bill("old", "end", "customer.subscription.deleted");
    expect(canceled).toMatchObject({ ignored: true, created: false, duplicate: false });
    for (const duplicate of [false, true]) {
      const replay = await bill("old", "late", "checkout.session.completed");
      expect(replay).toMatchObject({ ignored: true, created: false, duplicate });
      expect(replay).not.toHaveProperty("apiKey");
    }
    expect(await database().prepare("SELECT * FROM accounts WHERE email = ?").bind(email).first()).toBeNull();
    expect(await database().prepare("SELECT COUNT(*) AS n FROM api_keys").first()).toEqual(before);
    const replacement = await bill("new", "paid", "checkout.session.completed");
    expect(replacement).toMatchObject({ plan: "paid", created: true });
    const stale = await bill("old", "other", "customer.subscription.updated", "active", `other-${email}`);
    expect(stale).toMatchObject({ ignored: true, created: false });
    expect(stale).not.toHaveProperty("apiKey");
  });

  it("keeps a concurrent cancellation and checkout on the free plan", async () => {
    const { bill, email } = billingFixture();
    const free = await createFree(email);
    await Promise.all([
      bill("race", "paid", "checkout.session.completed"),
      bill("race", "end", "customer.subscription.deleted"),
    ]);
    const stale = await bill("race", "delayed", "customer.subscription.updated");
    expect(stale).toMatchObject({ accountId: free.accountId, plan: "free", ignored: true });
    const late = await bill("race", "retry", "checkout.session.completed", "canceled");
    expect(late).toMatchObject({ accountId: free.accountId, plan: "free", ignored: true });
  });

  it("protects canceled rows written before subscription markers existed", async () => {
    const { bill, suffix, email } = billingFixture();
    const { accountId } = await createFree(email);
    await database().prepare("UPDATE accounts SET stripe_subscription_id = ?, stripe_status = 'canceled' WHERE id = ?")
      .bind(`sub_old_${suffix}`, accountId).run();
    const next = await bill("new", "new", "checkout.session.completed");
    expect(next).toMatchObject({ plan: "paid", accountId });
    const replay = await bill("old", "late", "customer.subscription.updated");
    expect(replay).toMatchObject({ plan: "paid", ignored: true });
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
    expect(called.remaining).toBe("50");
    const usage = await mcp(`Bearer ${account.apiKey}`, toolCall(2, "usage"));
    const report = JSON.parse(((usage.json.result as { content: Array<{ text: string }> }).content[0]?.text ?? "").split("\n\n")[1] ?? "{}") as { used: number };
    expect(report.used).toBe(0);
  });
});

interface UsageBody {
  accountId: string;
  email: string;
  plan: string;
  limit: number;
  used: number;
  remaining: number;
  month: string;
  resets: string;
  stripeStatus: string | null;
}

async function postUsage(email: string, authorization: string | undefined = BILLING): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (authorization !== undefined) headers.authorization = authorization;
  return call("/internal/usage", {
    method: "POST",
    headers,
    body: JSON.stringify({ email }),
  });
}

async function storedCalls(accountId: string, month: string): Promise<number | null> {
  const row = await database()
    .prepare("SELECT calls FROM usage_monthly WHERE account_id = ? AND year_month = ?")
    .bind(accountId, month)
    .first<{ calls: number }>();
  return row ? row.calls : null;
}

function adjacentMonth(now: Date, offset: number): string {
  return utcYearMonth(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 15)));
}

describe("hosted internal usage", () => {
  it("rejects a missing or wrong billing secret", async () => {
    const missing = await call("/internal/usage", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "person@example.com" }),
    });
    expect(missing.status).toBe(401);
    expect(await missing.json()).toEqual({ error: "unauthorized" });
    expect(missing.headers.get("www-authenticate")).toContain("Bearer");

    const wrong = await postUsage("person@example.com", "Bearer wrong-secret");
    expect(wrong.status).toBe(401);
    expect(await wrong.json()).toEqual({ error: "unauthorized" });
  });

  it("returns 400 for an invalid body", async () => {
    const badEmail = await postUsage("not-an-email");
    expect(badEmail.status).toBe(400);
    expect(await badEmail.json()).toEqual({ error: "invalid_request", field: "email" });

    const badJson = await call("/internal/usage", {
      method: "POST",
      headers: { authorization: BILLING, "content-type": "application/json" },
      body: "{",
    });
    expect(badJson.status).toBe(400);
    expect(await badJson.json()).toEqual({ error: "invalid_json" });
  });

  it("returns 404 when the email has no account", async () => {
    const response = await postUsage(`missing-${crypto.randomUUID()}@example.com`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "account_not_found" });
  });

  it("reports the free-plan count and matches the remaining header without incrementing", async () => {
    const raw = `Free-${crypto.randomUUID()}@Example.com`;
    const account = await createFree(raw);
    const month = utcYearMonth(new Date());
    await setCalls(account.accountId, 12, month);

    const response = await postUsage(`  ${raw}  `);
    const text = await response.text();
    expect(response.status, text).toBe(200);
    const body = JSON.parse(text) as UsageBody;
    expect(body).toEqual({
      accountId: account.accountId,
      email: raw.trim().toLowerCase(),
      plan: "free",
      limit: 50,
      used: 12,
      remaining: 38,
      month,
      resets: monthResetsAt(month),
      stripeStatus: null,
    });

    const listed = await mcp(`Bearer ${account.apiKey}`, toolCall(1, "usage"));
    expect(listed.remaining).toBe("38");
    expect(await storedCalls(account.accountId, month)).toBe(12);

    const rejected = await mcp(`Bearer ${account.apiKey}`, toolCall(2, "not-a-tool"));
    expect(rejected.remaining).toBe("38");
    expect(await storedCalls(account.accountId, month)).toBe(12);

    const billed = await mcp(
      `Bearer ${account.apiKey}`,
      toolCall(3, "doc_semantic_diff", {
        leftBase64: oracle.case02.leftBase64,
        leftName: oracle.case02.leftName,
        rightBase64: oracle.case02.rightBase64,
        rightName: oracle.case02.rightName,
      }),
    );
    expect(billed.remaining).toBe("37");
    const after = await postUsage(raw.trim().toLowerCase());
    const afterBody = (await after.json()) as UsageBody;
    expect(after.status).toBe(200);
    expect(afterBody.used).toBe(13);
    expect(afterBody.remaining).toBe(37);
    expect(await storedCalls(account.accountId, month)).toBe(13);
  });

  it("reports the paid-plan count and the stored stripe status", async () => {
    const email = `paid-usage-${crypto.randomUUID()}@example.com`;
    const suffix = crypto.randomUUID().replace(/-/gu, "");
    const created = await call("/internal/billing", {
      method: "POST",
      headers: { authorization: BILLING, "content-type": "application/json" },
      body: JSON.stringify({
        email,
        stripeCustomerId: `cus_${suffix}`,
        stripeSubscriptionId: `sub_${suffix}`,
        stripeStatus: "active",
        stripeEventId: `evt_${suffix}`,
        stripeEventType: "checkout.session.completed",
      }),
    });
    const createdText = await created.text();
    expect(created.status, createdText).toBe(200);
    const account = JSON.parse(createdText) as { accountId: string; apiKey: string };
    const updated = await call("/internal/billing", {
      method: "POST",
      headers: { authorization: BILLING, "content-type": "application/json" },
      body: JSON.stringify({
        email,
        stripeCustomerId: `cus_${suffix}`,
        stripeSubscriptionId: `sub_${suffix}`,
        stripeStatus: "past_due",
        stripeEventId: `evt_${suffix}b`,
        stripeEventType: "customer.subscription.updated",
      }),
    });
    expect(updated.status).toBe(200);

    const month = utcYearMonth(new Date());
    await setCalls(account.accountId, 250, month);
    const response = await postUsage(email.toUpperCase());
    const text = await response.text();
    expect(response.status, text).toBe(200);
    const body = JSON.parse(text) as UsageBody;
    expect(body.plan).toBe("paid");
    expect(body.limit).toBe(1000);
    expect(body.used).toBe(250);
    expect(body.remaining).toBe(750);
    expect(body.stripeStatus).toBe("past_due");
    expect(body.month).toBe(month);
    expect(body.resets).toBe(monthResetsAt(month));
    expect(body.accountId).toBe(account.accountId);
    expect(body.email).toBe(email);

    const listed = await mcp(`Bearer ${account.apiKey}`, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    expect(listed.remaining).toBe("750");
    expect(await storedCalls(account.accountId, month)).toBe(250);
  });

  it("counts only the current UTC month across a month boundary", async () => {
    const email = `boundary-${crypto.randomUUID()}@example.com`;
    const account = await createFree(email);
    const now = new Date();
    const month = utcYearMonth(now);
    const previous = adjacentMonth(now, -1);
    const next = adjacentMonth(now, 1);
    await setCalls(account.accountId, 40, previous);
    await setCalls(account.accountId, 7, month);
    await setCalls(account.accountId, 99, next);

    const response = await postUsage(email);
    const text = await response.text();
    expect(response.status, text).toBe(200);
    const body = JSON.parse(text) as UsageBody;
    expect(body.used).toBe(7);
    expect(body.remaining).toBe(43);
    expect(body.month).toBe(month);
    expect(body.resets).toBe(monthResetsAt(month));
    const [yearText, monthText] = month.split("-");
    expect(body.resets).toBe(new Date(Date.UTC(Number(yearText), Number(monthText), 1)).toISOString());
    expect(await storedCalls(account.accountId, previous)).toBe(40);
    expect(await storedCalls(account.accountId, month)).toBe(7);
    expect(await storedCalls(account.accountId, next)).toBe(99);
  });
});
