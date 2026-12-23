import { secretMatches } from "../auth.js";
import {
  applyBilling,
  createAccount,
  getAccountByEmail,
  isBillingEventType,
  parseEmail,
  publicAccount,
  rotateApiKey,
  type BillingInput,
} from "./accounts.js";
import { asRecord, json } from "./http.js";
import { readUsage } from "./meter.js";
import { isStripeStatus } from "./plan.js";

const MAX_BODY = 16 * 1024;

export async function handleInternal(request: Request, env: HostedEnv, path: string): Promise<Response> {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const denied = billingAuth(request, env);
  if (denied) return denied;
  const parsed = await readJson(request);
  if (parsed instanceof Response) return parsed;
  const now = new Date();
  switch (path) {
    case "/internal/accounts":
      return createFreeAccount(env.HOSTED_DB, parsed, now);
    case "/internal/api-keys":
      return rotateKey(env.HOSTED_DB, parsed, now);
    case "/internal/usage":
      return reportUsage(env.HOSTED_DB, parsed, now);
    case "/internal/billing":
      return bill(env.HOSTED_DB, parsed, now);
    default:
      return json({ error: "not_found" }, 404);
  }
}

function billingAuth(request: Request, env: HostedEnv): Response | undefined {
  if (!env.HOSTED_BILLING_SECRET) return json({ error: "billing_not_configured" }, 503);
  if (!secretMatches(request.headers.get("authorization"), env.HOSTED_BILLING_SECRET)) {
    return json({ error: "unauthorized" }, 401, { "www-authenticate": "Bearer" });
  }
  return undefined;
}

async function createFreeAccount(db: D1Database, body: unknown, now: Date): Promise<Response> {
  const record = asRecord(body);
  const email = parseEmail(record?.email);
  if (!email) return json({ error: "invalid_request", field: "email" }, 400);
  const existing = await getAccountByEmail(db, email);
  if (existing) return json({ error: "account_exists", ...publicAccount(existing) }, 409);
  const created = await createAccount(db, email, "free", now);
  return json({ ...publicAccount(created.account), apiKey: created.apiKey }, 201);
}

async function reportUsage(db: D1Database, body: unknown, now: Date): Promise<Response> {
  const record = asRecord(body);
  const email = parseEmail(record?.email);
  if (!email) return json({ error: "invalid_request", field: "email" }, 400);
  const account = await getAccountByEmail(db, email);
  if (!account) return json({ error: "account_not_found" }, 404);
  const usage = await readUsage(db, account, now);
  return json({
    ...publicAccount(account),
    used: usage.used,
    remaining: usage.remaining,
    month: usage.month,
    resets: usage.resets,
    stripeStatus: account.stripeStatus,
  });
}

async function rotateKey(db: D1Database, body: unknown, now: Date): Promise<Response> {
  const record = asRecord(body);
  const email = parseEmail(record?.email);
  if (!email) return json({ error: "invalid_request", field: "email" }, 400);
  const account = await getAccountByEmail(db, email);
  if (!account) return json({ error: "account_not_found" }, 404);
  const apiKey = await rotateApiKey(db, account.id, now);
  return json({ ...publicAccount(account), apiKey });
}

async function bill(db: D1Database, body: unknown, now: Date): Promise<Response> {
  const input = parseBilling(body);
  if ("field" in input) return json({ error: "invalid_request", field: input.field }, 400);
  const outcome = await applyBilling(db, input, now);
  switch (outcome.kind) {
    case "created":
      return json({ ...publicAccount(outcome.account), stripeStatus: outcome.account.stripeStatus, created: true, duplicate: false, apiKey: outcome.apiKey });
    case "updated":
      return json({ ...publicAccount(outcome.account), stripeStatus: outcome.account.stripeStatus, created: false, duplicate: false });
    case "duplicate":
      return json({ ...publicAccount(outcome.account), stripeStatus: outcome.account.stripeStatus, created: false, duplicate: true });
    case "ignored":
      return json({
        ...(outcome.account ? { ...publicAccount(outcome.account), stripeStatus: outcome.account.stripeStatus } : {}),
        ignored: true,
        created: false,
        duplicate: outcome.duplicate,
      });
    case "email_in_use":
      return json({ error: "email_in_use" }, 409);
    default: {
      const neverOutcome: never = outcome;
      return neverOutcome;
    }
  }
}

function parseBilling(body: unknown): BillingInput | { field: string } {
  const record = asRecord(body);
  if (!record) return { field: "body" };
  const email = parseEmail(record.email);
  if (!email) return { field: "email" };
  const stripeCustomerId = stripeId(record.stripeCustomerId, "cus_");
  if (!stripeCustomerId) return { field: "stripeCustomerId" };
  const stripeSubscriptionId = stripeId(record.stripeSubscriptionId, "sub_");
  if (!stripeSubscriptionId) return { field: "stripeSubscriptionId" };
  const stripeEventId = stripeId(record.stripeEventId, "evt_");
  if (!stripeEventId) return { field: "stripeEventId" };
  if (typeof record.stripeEventType !== "string" || !isBillingEventType(record.stripeEventType)) return { field: "stripeEventType" };
  if (typeof record.stripeStatus !== "string" || !isStripeStatus(record.stripeStatus)) return { field: "stripeStatus" };
  return {
    email,
    stripeCustomerId,
    stripeSubscriptionId,
    stripeStatus: record.stripeStatus,
    stripeEventId,
    stripeEventType: record.stripeEventType,
  };
}

function stripeId(value: unknown, prefix: string): string | undefined {
  if (typeof value !== "string") return undefined;
  if (!value.startsWith(prefix) || value.length > 255) return undefined;
  if (!/^[\w]+$/u.test(value)) return undefined;
  return value;
}

async function readJson(request: Request): Promise<unknown | Response> {
  const length = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > MAX_BODY) return json({ error: "payload_too_large" }, 413);
  const text = await request.text();
  if (text.length > MAX_BODY) return json({ error: "payload_too_large" }, 413);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
}
