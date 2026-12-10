import { HOSTED_USAGE_TOOL, type HostedUsageReport } from "../mcp.js";
import type { Account } from "./accounts.js";
import { json } from "./http.js";
import { limitFor, monthResetsAt, PAID_CALLS, PAID_PRICE_USD, PRICING_URL, utcYearMonth, type HostedPlan } from "./plan.js";

export interface UsageSnapshot extends HostedUsageReport {
  plan: HostedPlan;
}

const RECORD_SQL = `INSERT INTO usage_monthly (account_id, year_month, calls)
  VALUES (?1, ?2, 1)
  ON CONFLICT (account_id, year_month) DO UPDATE SET
    calls = usage_monthly.calls + 1
  RETURNING calls`;

/** Count a call only after the tool succeeded. A rejected call is not recorded. */
export async function recordSuccessfulCall(db: D1Database, account: Account, now: Date): Promise<UsageSnapshot> {
  const month = utcYearMonth(now);
  const limit = limitFor(account.plan);
  const recorded = await db.prepare(RECORD_SQL).bind(account.id, month).first<{ calls: number }>();
  if (!recorded) throw new Error("usage count missing");
  return snapshot(account.plan, limit, asCount(recorded.calls), month);
}

export async function readUsage(db: D1Database, account: Account, now: Date): Promise<UsageSnapshot> {
  const month = utcYearMonth(now);
  const limit = limitFor(account.plan);
  const used = await readCalls(db, account.id, month);
  return snapshot(account.plan, limit, used, month);
}

export function capReachedResponse(id: string | number | null, snapshot: UsageSnapshot): Response {
  const text = [
    `Monthly tool-call limit reached (${snapshot.used}/${snapshot.limit} on the ${snapshot.plan} plan for ${snapshot.month}).`,
    "This call was not run.",
    `The count resets at ${snapshot.resets}.`,
    `The paid hosted plan is $${PAID_PRICE_USD}/month for ${PAID_CALLS} calls.`,
    `Upgrade at ${PRICING_URL}`,
    "The usage tool reports the current count and is not counted.",
  ].join(" ");
  const headers = new Headers({
    "content-type": "application/json",
    "cache-control": "no-store",
    "x-mergeclause-calls-remaining": "0",
  });
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id,
      result: {
        content: [{ type: "text", text }],
        isError: true,
      },
    }),
    { status: 200, headers },
  );
}

export function batchRejectedResponse(): Response {
  return json(
    {
      jsonrpc: "2.0",
      id: null,
      error: {
        code: -32600,
        message: "JSON-RPC batches are not supported on the hosted server. Send one message per request.",
      },
    },
    400,
  );
}

export type RpcView = { kind: "pass" } | { kind: "batch" } | { kind: "bill"; id: string | number | null };

/** A `tools/call` other than `usage` is one billable call. Listing tools and initialize are not. */
export function inspectRpc(body: ArrayBuffer): RpcView {
  if (body.byteLength === 0) return { kind: "pass" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return { kind: "pass" };
  }
  if (Array.isArray(parsed)) return { kind: "batch" };
  if (!parsed || typeof parsed !== "object") return { kind: "pass" };
  const message = parsed as { method?: unknown; id?: unknown; params?: unknown };
  if (message.method !== "tools/call") return { kind: "pass" };
  const params = message.params;
  const name = params && typeof params === "object" && "name" in params ? (params as { name?: unknown }).name : undefined;
  if (name === HOSTED_USAGE_TOOL) return { kind: "pass" };
  return { kind: "bill", id: rpcId(message.id) };
}

export function withRemaining(response: Response, remaining: number): Response {
  const headers = new Headers(response.headers);
  headers.set("x-mergeclause-calls-remaining", String(remaining));
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/** A tools/call counts only when the tool result is present and not an error. */
export async function toolCallSucceeded(response: Response): Promise<boolean> {
  if (!response.ok) return false;
  let body: unknown;
  try {
    body = JSON.parse(await response.clone().text());
  } catch {
    return false;
  }
  if (!body || typeof body !== "object") return false;
  const message = body as { error?: unknown; result?: { isError?: boolean } };
  if (message.error) return false;
  if (!message.result || message.result.isError === true) return false;
  return true;
}

export function replayRequest(request: Request, body: ArrayBuffer): Request {
  const bodyless = request.method === "GET" || request.method === "HEAD";
  return new Request(request, { body: bodyless ? undefined : body });
}

async function readCalls(db: D1Database, accountId: string, month: string): Promise<number> {
  const row = await db
    .prepare("SELECT calls FROM usage_monthly WHERE account_id = ? AND year_month = ?")
    .bind(accountId, month)
    .first<{ calls: number }>();
  return row ? asCount(row.calls) : 0;
}

function snapshot(plan: HostedPlan, limit: number, used: number, month: string): UsageSnapshot {
  const remaining = Math.max(0, limit - used);
  return { plan, limit, used, remaining, month, resets: monthResetsAt(month) };
}

function asCount(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint") return Number(value);
  throw new Error("usage count missing");
}

function rpcId(value: unknown): string | number | null {
  if (typeof value === "string" || typeof value === "number" || value === null) return value;
  return null;
}
