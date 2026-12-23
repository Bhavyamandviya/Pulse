// Plan catalog shared by ingestion (to turn a Stripe price into a plan + MRR) and the seed generator.

// Self-serve plans (the dashboard charts these). The demo data also has enterprise: sales-led, annual, invoiced.
export const PLANS = ["starter", "growth", "scale"] as const;
export type Plan = (typeof PLANS)[number];
export type Interval = "month" | "year";

export const PLAN_LABEL: Record<string, string> = { starter: "Starter", growth: "Growth", scale: "Scale", enterprise: "Enterprise" };

export const COMPANY = {
  name: "Quillstack",
  blurb: "a fictional team-docs SaaS",
};

/** Monthly recurring revenue, in cents, for one subscription item. Annual prices are spread over 12 months. */
export function mrrCents(unitAmount: number, interval: string, intervalCount: number, quantity: number): number {
  const months = interval === "year" ? 12 * intervalCount : interval === "week" ? intervalCount / 4.345 : intervalCount;
  return Math.round((unitAmount * quantity) / Math.max(months, 0.01));
}

/** Best-effort plan name for a Stripe price: metadata.plan, then the lookup_key prefix, then the nickname. */
export function planOf(price: { metadata?: Record<string, string> | null; lookup_key?: string | null; nickname?: string | null }): string {
  const fromMeta = price.metadata?.plan;
  if (fromMeta) return fromMeta.toLowerCase();
  const fromKey = price.lookup_key?.split("_")[0];
  if (fromKey) return fromKey.toLowerCase();
  return price.nickname?.toLowerCase().split(/\s+/)[0] ?? "other";
}
