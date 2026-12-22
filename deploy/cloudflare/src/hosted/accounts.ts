import { isApiKey, keyPrefix, mintApiKey, sha256Hex } from "./keys.js";
import { accountPlan, limitFor, normalizeEmail, planForStripeStatus, type HostedPlan } from "./plan.js";

export interface Account {
  id: string;
  email: string;
  plan: HostedPlan;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  stripeStatus: string | null;
  createdAt: string;
  updatedAt: string;
}

interface AccountRow {
  id: string;
  email: string;
  plan: string;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  stripe_status: string | null;
  created_at: string;
  updated_at: string;
}

export interface BillingInput {
  email: string;
  stripeCustomerId: string;
  stripeSubscriptionId: string;
  stripeStatus: string;
  stripeEventId: string;
  stripeEventType: string;
}

export type BillingOutcome =
  | { kind: "created"; account: Account; apiKey: string }
  | { kind: "updated"; account: Account }
  | { kind: "duplicate"; account: Account }
  | { kind: "email_in_use" };

const BILLING_EVENTS = [
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
] as const;

type BillingEventType = (typeof BILLING_EVENTS)[number];

export function isBillingEventType(value: string): value is BillingEventType {
  switch (value) {
    case "checkout.session.completed":
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
      return true;
    default:
      return false;
  }
}

export async function createAccount(db: D1Database, email: string, plan: HostedPlan, now: Date): Promise<{ account: Account; apiKey: string }> {
  const minted = mintApiKey();
  const id = newAccountId();
  const nowIso = now.toISOString();
  await db.batch([
    db
      .prepare(
        `INSERT INTO accounts (
          id, email, plan, stripe_customer_id, stripe_subscription_id, stripe_status, created_at, updated_at
        ) VALUES (?, ?, ?, NULL, NULL, NULL, ?, ?)`,
      )
      .bind(id, email, plan, nowIso, nowIso),
    await insertKey(db, id, minted, nowIso),
  ]);
  const account = await getAccount(db, id);
  if (!account) throw new Error("account missing after insert");
  return { account, apiKey: minted };
}

export async function getAccount(db: D1Database, id: string): Promise<Account | null> {
  const row = await db.prepare("SELECT * FROM accounts WHERE id = ?").bind(id).first<AccountRow>();
  return row ? toAccount(row) : null;
}

export async function getAccountByEmail(db: D1Database, email: string): Promise<Account | null> {
  const row = await db.prepare("SELECT * FROM accounts WHERE email = ?").bind(email).first<AccountRow>();
  return row ? toAccount(row) : null;
}

export async function accountForApiKey(db: D1Database, token: string): Promise<Account | null> {
  const trimmed = token.trim();
  if (!isApiKey(trimmed)) return null;
  const hash = await sha256Hex(trimmed);
  const row = await db
    .prepare(
      `SELECT accounts.*
       FROM api_keys
       JOIN accounts ON accounts.id = api_keys.account_id
       WHERE api_keys.key_hash = ? AND api_keys.revoked_at IS NULL`,
    )
    .bind(hash)
    .first<AccountRow>();
  return row ? toAccount(row) : null;
}

export async function rotateApiKey(db: D1Database, accountId: string, now: Date): Promise<string> {
  const minted = mintApiKey();
  const nowIso = now.toISOString();
  await db.batch([
    db.prepare("UPDATE api_keys SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL").bind(nowIso, accountId),
    await insertKey(db, accountId, minted, nowIso),
  ]);
  return minted;
}

export async function applyBilling(db: D1Database, input: BillingInput, now: Date): Promise<BillingOutcome> {
  const seen = await db.prepare("SELECT stripe_event_id FROM billing_events WHERE stripe_event_id = ?").bind(input.stripeEventId).first();
  if (seen) {
    const account = await findBillingAccount(db, input);
    if (!account) throw new Error("billing event stored without an account");
    return { kind: "duplicate", account };
  }

  const status = appliedStatus(input);
  const plan = planForStripeStatus(status);
  const found = await findBillingAccount(db, input);
  if (!found) {
    try {
      return { kind: "created", ...(await insertBillingAccount(db, input, plan, status, now)) };
    } catch (error) {
      if (constraintKind(error) !== "email") throw error;
      return { kind: "email_in_use" };
    }
  }

  const taken = await getAccountByEmail(db, input.email);
  if (taken && taken.id !== found.id) return { kind: "email_in_use" };

  try {
    const account = await updateBillingAccount(db, found.id, input, plan, status, now);
    return { kind: "updated", account };
  } catch (error) {
    if (constraintKind(error) === "event") {
      const account = await getAccount(db, found.id);
      if (!account) throw error;
      return { kind: "duplicate", account };
    }
    throw error;
  }
}

export function publicAccount(account: Account): { accountId: string; email: string; plan: HostedPlan; limit: number } {
  return {
    accountId: account.id,
    email: account.email,
    plan: account.plan,
    limit: limitFor(account.plan),
  };
}

export function parseEmail(value: unknown): string | undefined {
  return typeof value === "string" ? normalizeEmail(value) : undefined;
}

function appliedStatus(input: BillingInput): string {
  if (input.stripeEventType === "customer.subscription.deleted") return "canceled";
  return input.stripeStatus;
}

async function findBillingAccount(db: D1Database, input: BillingInput): Promise<Account | null> {
  const bySubscription = await db
    .prepare("SELECT * FROM accounts WHERE stripe_subscription_id = ?")
    .bind(input.stripeSubscriptionId)
    .first<AccountRow>();
  if (bySubscription) return toAccount(bySubscription);
  return getAccountByEmail(db, input.email);
}

async function insertBillingAccount(
  db: D1Database,
  input: BillingInput,
  plan: HostedPlan,
  status: string,
  now: Date,
): Promise<{ account: Account; apiKey: string }> {
  const minted = mintApiKey();
  const id = newAccountId();
  const nowIso = now.toISOString();
  await db.batch([
    db
      .prepare(
        `INSERT INTO accounts (
          id, email, plan, stripe_customer_id, stripe_subscription_id, stripe_status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, input.email, plan, input.stripeCustomerId, input.stripeSubscriptionId, status, nowIso, nowIso),
    await insertKey(db, id, minted, nowIso),
    db.prepare("INSERT INTO billing_events (stripe_event_id, received_at) VALUES (?, ?)").bind(input.stripeEventId, nowIso),
  ]);
  const account = await getAccount(db, id);
  if (!account) throw new Error("account missing after billing insert");
  return { account, apiKey: minted };
}

async function updateBillingAccount(
  db: D1Database,
  accountId: string,
  input: BillingInput,
  plan: HostedPlan,
  status: string,
  now: Date,
): Promise<Account> {
  const nowIso = now.toISOString();
  // An email can match a replacement subscription. Check the current ID at
  // write time so a delayed downgrade is recorded without changing that account.
  await db.batch([
    db
      .prepare(
        `UPDATE accounts SET
          email = ?,
          plan = ?,
          stripe_customer_id = ?,
          stripe_subscription_id = ?,
          stripe_status = ?,
          updated_at = ?
        WHERE id = ?
          AND (? = 'paid' OR stripe_subscription_id IS NULL OR stripe_subscription_id = ?)`,
      )
      .bind(input.email, plan, input.stripeCustomerId, input.stripeSubscriptionId, status, nowIso, accountId, plan, input.stripeSubscriptionId),
    db.prepare("INSERT INTO billing_events (stripe_event_id, received_at) VALUES (?, ?)").bind(input.stripeEventId, nowIso),
  ]);
  const account = await getAccount(db, accountId);
  if (!account) throw new Error("account missing after billing update");
  return account;
}

async function insertKey(db: D1Database, accountId: string, apiKey: string, nowIso: string): Promise<D1PreparedStatement> {
  const hash = await sha256Hex(apiKey);
  return db
    .prepare("INSERT INTO api_keys (key_hash, account_id, prefix, created_at, revoked_at) VALUES (?, ?, ?, ?, NULL)")
    .bind(hash, accountId, keyPrefix(apiKey), nowIso);
}

function newAccountId(): string {
  const id = `acct_${crypto.randomUUID()}`;
  if (id.includes(":")) throw new Error("account id must not contain a colon");
  return id;
}

function toAccount(row: AccountRow): Account {
  return {
    id: row.id,
    email: row.email,
    plan: accountPlan(row.plan),
    stripeCustomerId: row.stripe_customer_id,
    stripeSubscriptionId: row.stripe_subscription_id,
    stripeStatus: row.stripe_status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function constraintKind(error: unknown): "email" | "event" | "other" | undefined {
  if (!(error instanceof Error)) return undefined;
  const message = error.message.toLowerCase();
  if (!message.includes("constraint") && !message.includes("unique")) return undefined;
  if (message.includes("billing_events") || message.includes("stripe_event_id")) return "event";
  if (message.includes("email")) return "email";
  return "other";
}
