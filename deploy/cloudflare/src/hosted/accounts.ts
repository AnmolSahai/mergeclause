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
  | { kind: "ignored"; account: Account | null; duplicate: boolean }
  | { kind: "email_in_use" };

const BILLING_EVENTS = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
] as const;

type BillingEventType = (typeof BILLING_EVENTS)[number];

export function isBillingEventType(value: string): value is BillingEventType {
  return BILLING_EVENTS.some((type) => type === value);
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
  if (seen) return existingOutcome(await findBillingAccount(db, input), input, true);

  const status = appliedStatus(input);
  const plan = planForStripeStatus(status);
  const nowIso = now.toISOString();
  const record = db.prepare("INSERT INTO billing_events (stripe_event_id, received_at) VALUES (?, ?)").bind(input.stripeEventId, nowIso);

  try {
    if (isTerminal(status)) {
      // Subscription IDs never reopen. Persist the terminal fact even if this
      // arrives before checkout or after the account switches subscriptions.
      await db.batch([
        record,
        db.prepare("INSERT OR IGNORE INTO billing_events (stripe_event_id, received_at) VALUES (?, ?)").bind(terminalKey(input), nowIso),
        db.prepare(
          `UPDATE accounts SET plan = 'free', stripe_status = ?, updated_at = ?
           WHERE stripe_subscription_id = ? AND COALESCE(stripe_status, '') NOT IN ('canceled', 'incomplete_expired')`,
        ).bind(status, nowIso, input.stripeSubscriptionId),
      ]);
      return existingOutcome(await findBillingAccount(db, input), input, false);
    }

    const found = await findBillingAccount(db, input);
    if (!found) {
      return await insertBillingAccount(db, input, plan, status, nowIso, record);
    }
    const taken = await getAccountByEmail(db, input.email);
    if (taken && taken.id !== found.id) return { kind: "email_in_use" };

    const account = await updateBillingAccount(db, found.id, input, plan, status, nowIso, record);
    return existingOutcome(account, input, false);
  } catch (error) {
    // The transaction starts with record, so a concurrent duplicate rolls
    // back without changing the account or minting another usable key.
    if (constraintKind(error) === "event") return existingOutcome(await findBillingAccount(db, input), input, true);
    if (constraintKind(error) === "email") return { kind: "email_in_use" };
    throw error;
  }
}

function isTerminal(status: string | null): boolean {
  return status === "canceled" || status === "incomplete_expired";
}

// Stripe event IDs always start with evt_. This disjoint namespace makes
// subscription closure durable without relying on webhook arrival order.
function terminalKey(input: BillingInput): string {
  return `terminal:${input.stripeSubscriptionId}`;
}

function existingOutcome(account: Account | null, input: BillingInput, duplicate: boolean): BillingOutcome {
  if (
    !account ||
    account.stripeSubscriptionId !== input.stripeSubscriptionId ||
    (isTerminal(account.stripeStatus) && (!isTerminal(appliedStatus(input)) || input.stripeEventType.startsWith("checkout.")))
  ) {
    return { kind: "ignored", account, duplicate };
  }
  return { kind: duplicate ? "duplicate" : "updated", account };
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
  nowIso: string,
  record: D1PreparedStatement,
): Promise<BillingOutcome> {
  const minted = mintApiKey();
  const id = newAccountId();
  await db.batch([
    record,
    db
      .prepare(
        `INSERT INTO accounts (
          id, email, plan, stripe_customer_id, stripe_subscription_id, stripe_status, created_at, updated_at
        ) SELECT ?, ?, ?, ?, ?, ?, ?, ?
          WHERE NOT EXISTS (SELECT 1 FROM billing_events WHERE stripe_event_id = ?)`,
      )
      .bind(id, input.email, plan, input.stripeCustomerId, input.stripeSubscriptionId, status, nowIso, nowIso, terminalKey(input)),
    await insertKey(db, id, minted, nowIso),
  ]);
  const account = await getAccount(db, id);
  if (!account || isTerminal(account.stripeStatus) || account.stripeSubscriptionId !== input.stripeSubscriptionId) {
    return { kind: "ignored", account, duplicate: false };
  }
  return { kind: "created", account, apiKey: minted };
}

async function updateBillingAccount(
  db: D1Database,
  accountId: string,
  input: BillingInput,
  plan: HostedPlan,
  status: string,
  nowIso: string,
  record: D1PreparedStatement,
): Promise<Account> {
  await db.batch([
    record,
    // Preserve terminal rows written by older Workers before replacing an ID.
    db.prepare(
      `INSERT OR IGNORE INTO billing_events (stripe_event_id, received_at)
       SELECT 'terminal:' || stripe_subscription_id, ? FROM accounts
       WHERE id = ? AND stripe_subscription_id IS NOT NULL AND stripe_status IN ('canceled', 'incomplete_expired')`,
    ).bind(nowIso, accountId),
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
          AND (? = 'paid' OR stripe_subscription_id IS NULL OR stripe_subscription_id = ?)
          AND NOT EXISTS (SELECT 1 FROM billing_events WHERE stripe_event_id = ?)`,
      )
      .bind(input.email, plan, input.stripeCustomerId, input.stripeSubscriptionId, status, nowIso, accountId, plan, input.stripeSubscriptionId, terminalKey(input)),
  ]);
  const account = await getAccount(db, accountId);
  if (!account) throw new Error("account missing after billing update");
  return account;
}

async function insertKey(db: D1Database, accountId: string, apiKey: string, nowIso: string): Promise<D1PreparedStatement> {
  const hash = await sha256Hex(apiKey);
  // The preceding billing insert can be skipped when a cancellation won the race.
  return db
    .prepare(`INSERT INTO api_keys (key_hash, account_id, prefix, created_at, revoked_at)
              SELECT ?, id, ?, ?, NULL FROM accounts WHERE id = ?`)
    .bind(hash, keyPrefix(apiKey), nowIso, accountId);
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
