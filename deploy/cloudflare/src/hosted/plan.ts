export const FREE_CALLS = 50;
export const PAID_CALLS = 1000;
export const PAID_PRICE_USD = 19;
export const PRICING_URL = "https://mergeclause.com/pricing/";

const STRIPE_STATUSES = [
  "active",
  "trialing",
  "past_due",
  "canceled",
  "unpaid",
  "incomplete",
  "incomplete_expired",
  "paused",
] as const;

type StripeStatus = (typeof STRIPE_STATUSES)[number];

export type HostedPlan = "free" | "paid";

export function accountPlan(value: string): HostedPlan {
  if (value !== "free" && value !== "paid") return "free";
  switch (value) {
    case "free":
    case "paid":
      return value;
    default: {
      const neverPlan: never = value;
      return neverPlan;
    }
  }
}

export function limitFor(plan: HostedPlan): number {
  switch (plan) {
    case "free":
      return FREE_CALLS;
    case "paid":
      return PAID_CALLS;
    default: {
      const neverPlan: never = plan;
      return neverPlan;
    }
  }
}

export function isStripeStatus(value: string): value is StripeStatus {
  switch (value) {
    case "active":
    case "trialing":
    case "past_due":
    case "canceled":
    case "unpaid":
    case "incomplete":
    case "incomplete_expired":
    case "paused":
      return true;
    default:
      return false;
  }
}

/** `active`, `trialing`, and `past_due` stay on the paid cap. Anything else, including an unknown status, is free. */
export function planForStripeStatus(status: string): HostedPlan {
  if (!isStripeStatus(status)) return "free";
  switch (status) {
    case "active":
    case "trialing":
    case "past_due":
      return "paid";
    case "canceled":
    case "unpaid":
    case "incomplete":
    case "incomplete_expired":
    case "paused":
      return "free";
    default: {
      const neverStatus: never = status;
      return neverStatus;
    }
  }
}

export function utcYearMonth(now: Date): string {
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${now.getUTCFullYear()}-${month}`;
}

/** First instant of the next UTC month, when `yearMonth` is `YYYY-MM`. */
export function monthResetsAt(yearMonth: string): string {
  const match = /^(\d{4})-(\d{2})$/u.exec(yearMonth);
  if (!match) throw new Error("yearMonth must be YYYY-MM");
  const year = Number(match[1]);
  const month = Number(match[2]);
  return new Date(Date.UTC(year, month, 1)).toISOString();
}

export function normalizeEmail(value: string): string | undefined {
  const cleaned = value.trim().toLowerCase();
  if (cleaned.length > 320) return undefined;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(cleaned)) return undefined;
  return cleaned;
}
