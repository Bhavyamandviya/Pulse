// Keeps the Quillstack data current after the seed ends (SEED_WINDOW.end): each finished UTC day gets
// a small batch of new events (a few signups, cancellations and plan changes, about 25 in all),
// signed and ingested like any other webhook. Existing events are never changed or re-dated, so the
// planted stories (March and July 2026) stay where they are.
//
// Safe to run at any time, twice, or concurrently: a day's event ids and counts depend only on the
// date, so whatever is already stored comes back as a duplicate. Nothing is dated in the future.
//
// Routine renewals of existing customers are left out on purpose, to keep the database small.
//
// Run by /api/cron/advance (daily, vercel.json), the Vercel build, and `npm run db:advance`.

import Stripe from "stripe";
import { db } from "../db";
import { handleStripeWebhook } from "../ingest";
import { stripeWebhookSecret } from "../secrets";
import { addMonths, API_VERSION, CHANNELS, COUNTRIES, DAY, FEEDBACK, makeIds, mulberry32, NAMES, pick, sec, SEED_WINDOW, type Rng } from "./generate";

type Obj = Record<string, unknown>;
type PriceRow = {
  id: string;
  product_id: string | null;
  plan: string;
  interval: string;
  unit_amount: number;
  lookup_key: string | null;
  version: number;
  active: boolean;
  created_at: Date;
};
type SubRow = { id: string; customer_id: string; price_id: string; plan: string; quantity: number; started_at: Date; period_start: Date; period_end: Date };

export type AdvanceResult = { days: number; events: number; upTo: string | null; remaining: number };

const HOUR = DAY / 24;
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/** The parts of a day that depend only on its date: how many of each event, and the id sequence. */
function planDay(day: number) {
  const rng = mulberry32(Math.round(day / DAY) * 7919 + 31);
  const ids = makeIds(mulberry32(Math.round(day / DAY) ^ 0x5eed0));
  const weekend = [0, 6].includes(new Date(day).getUTCDay());
  return {
    rng,
    ids,
    lastEventId: ids("evt", 20), // delivered last, so its presence means the day is complete
    signups: weekend ? 3 + Math.floor(rng() * 2) : 5 + Math.floor(rng() * 5),
    cancellations: 2 + Math.floor(rng() * 3),
    upgrades: rng() < 0.75 ? 1 : 2,
    downgrades: rng() < 0.35 ? 1 : 0,
  };
}

/** Ingest every finished day that is missing, oldest first, until `budgetMs` runs out. */
export async function advanceData({ now = Date.now(), budgetMs = Infinity }: { now?: number; budgetMs?: number } = {}): Promise<AdvanceResult> {
  const t0 = Date.now();
  const days: number[] = [];
  for (let d = SEED_WINDOW.end; d + DAY <= now; d += DAY) days.push(d);
  if (!days.length) return { days: 0, events: 0, upTo: null, remaining: 0 };

  const lastIds = days.map((d) => planDay(d).lastEventId);
  const stored = new Set((await db().stripeEvent.findMany({ where: { id: { in: lastIds } }, select: { id: true } })).map((e) => e.id));
  const missing = days.filter((_, i) => !stored.has(lastIds[i]));
  if (!missing.length) return { days: 0, events: 0, upTo: isoDay(days[days.length - 1]), remaining: 0 };

  // Seed prices only: a Stripe test account may have added newer ones with the same lookup keys.
  const prices = await db().$queryRaw<PriceRow[]>`
    SELECT id, product_id, plan, "interval", unit_amount, lookup_key, version, active, created_at
    FROM prices WHERE created_at < ${new Date(SEED_WINDOW.end)}`;
  if (!prices.some((p) => p.lookup_key === "growth_month_v2")) throw new Error("The seed data is not loaded: run npm run db:seed first.");

  let done = 0;
  let events = 0;
  for (const day of missing) {
    if (Date.now() - t0 > budgetMs) break;
    events += await ingestDay(day, prices);
    done++;
  }
  return { days: done, events, upTo: done ? isoDay(missing[done - 1]) : null, remaining: missing.length - done };
}

async function ingestDay(day: number, prices: PriceRow[]): Promise<number> {
  const secret = stripeWebhookSecret();
  if (!secret) throw new Error("STRIPE_WEBHOOK_SECRET is not set (see .env.example)");
  const { rng, ids, lastEventId, signups, cancellations, upgrades, downgrades } = planDay(day);
  const time = () => day + (6 + rng() * 16) * HOUR;
  let added = 0;

  const send = async (id: string, t: number, type: string, object: Obj, previous?: Obj) => {
    const payload = JSON.stringify({
      id,
      object: "event",
      api_version: API_VERSION,
      created: sec(t),
      livemode: false,
      pending_webhooks: 1,
      request: { id: null, idempotency_key: null },
      type,
      data: { object, ...(previous ? { previous_attributes: previous } : {}) },
    });
    const { status, body } = await handleStripeWebhook(payload, Stripe.webhooks.generateTestHeaderString({ payload, secret }));
    if (status !== 200) throw new Error(`${isoDay(day)} ${type} ${id}: HTTP ${status} ${JSON.stringify(body)}`);
    if (!body.duplicate) added++;
  };

  const byKey = (key: string) => prices.find((p) => p.lookup_key === key)!;
  const listPrice = (plan: string, interval: string) => byKey(`${plan}_${interval}_${plan === "growth" && interval === "month" ? "v2" : "v1"}`);

  // ---------- existing customers: cancellations and plan changes ----------
  // Ids are drawn before looking anything up, so a re-run can only ever repeat the same events.
  const changes = [
    ...Array.from({ length: cancellations }, () => "cancel" as const),
    ...Array.from({ length: upgrades }, () => "upgrade" as const),
    ...Array.from({ length: downgrades }, () => "downgrade" as const),
  ].map((kind) => ({ kind, id: ids("evt", 20), itemId: ids("si"), t: time(), r: rng(), feedback: pick(rng, FEEDBACK) }));
  const used = new Set<string>();
  for (const c of changes) {
    const s = (await candidates(c.kind, day)).find((x) => !used.has(x.customer_id));
    if (!s) continue;
    used.add(s.customer_id);
    const price = prices.find((p) => p.id === s.price_id);
    if (!price) continue;
    const before = subscription(s.id, s.customer_id, s.started_at.getTime(), s.period_start.getTime(), s.period_end.getTime(), price, s.quantity, c.itemId);
    if (c.kind === "cancel") {
      await send(c.id, c.t, "customer.subscription.deleted", {
        ...before,
        status: "canceled",
        canceled_at: sec(c.t),
        ended_at: sec(c.t),
        cancellation_details: { comment: null, feedback: c.feedback, reason: "cancellation_requested" },
      });
      continue;
    }
    const up = c.kind === "upgrade";
    let next = price;
    let quantity = s.quantity;
    if (s.plan === "scale") quantity += up ? 1 : -1;
    else next = listPrice(up ? (s.plan === "starter" ? "growth" : "scale") : "starter", "month");
    const after = subscription(s.id, s.customer_id, s.started_at.getTime(), s.period_start.getTime(), s.period_end.getTime(), next, quantity, c.itemId);
    await send(c.id, c.t, "customer.subscription.updated", after, { items: before.items });
  }

  // ---------- signups ----------
  const times = Array.from({ length: signups }, time).sort((a, b) => a - b);
  for (let i = 0; i < times.length; i++) {
    const t = times[i];
    const [customerId, subId, itemId, invoiceId] = [ids("cus"), ids("sub"), ids("si"), ids("in")];
    const [customerEvent, subEvent, drawn] = [ids("evt", 20), ids("evt", 20), ids("evt", 20)];
    const invoiceEvent = i === times.length - 1 ? lastEventId : drawn;
    const company = await freeName(rng);
    const channel = pick(rng, CHANNELS);
    const plan = pick(rng, { starter: 58, growth: 32, scale: 10 });
    const interval = rng() < { starter: 0.18, growth: 0.28, scale: 0.4 }[plan] ? "year" : "month";
    const quantity = plan === "scale" ? 1 + Math.floor(rng() * 3) : 1;
    const price = listPrice(plan, interval);
    const periodEnd = addMonths(t, interval === "month" ? 1 : 12);
    await send(customerEvent, t, "customer.created", {
      id: customerId,
      object: "customer",
      address: { country: pick(rng, COUNTRIES) },
      created: sec(t),
      currency: "usd",
      description: "Fictional customer (synthetic demo data)",
      email: `billing@${company.toLowerCase().replace(/[^a-z]+/g, "-")}.example`,
      livemode: false,
      metadata: { company, acquisition_channel: channel, fictional: "true" },
      name: company,
    });
    await send(subEvent, t + 2000, "customer.subscription.created", subscription(subId, customerId, t, t, periodEnd, price, quantity, itemId));
    const amount = price.unit_amount * quantity;
    await send(invoiceEvent, t + 4000, "invoice.paid", {
      id: invoiceId,
      object: "invoice",
      amount_due: amount,
      amount_paid: amount,
      amount_remaining: 0,
      attempt_count: 1,
      billing_reason: "subscription_create",
      created: sec(t + 4000),
      currency: "usd",
      customer: customerId,
      livemode: false,
      number: `QS-${100000 + Math.round((day - SEED_WINDOW.end) / DAY) * 10 + i}`,
      parent: { type: "subscription_details", subscription_details: { subscription: subId } },
      period_start: sec(t),
      period_end: sec(periodEnd),
      status: "paid",
      status_transitions: { finalized_at: sec(t + 4000), paid_at: sec(t + 4000) },
      subscription: subId,
    });
  }
  return added;
}

/**
 * Monthly subscriptions that could cancel or change plan on this day, in a stable pseudo-random
 * order. Cancellations are weighted by plan, roughly as in the seed (Starter churns most).
 */
function candidates(kind: "cancel" | "upgrade" | "downgrade", day: number): Promise<SubRow[]> {
  const start = new Date(day);
  return db().$queryRaw<SubRow[]>`
    SELECT s.id, s.customer_id, s.price_id, s.plan, s.quantity, s.started_at,
      s.current_period_start AS period_start, s.current_period_end AS period_end
    FROM subscriptions s JOIN prices p ON p.id = s.price_id
    WHERE s.status = 'active' AND s."interval" = 'month' AND s.plan IN ('starter', 'growth', 'scale')
      AND p.created_at < ${new Date(SEED_WINDOW.end)}
      AND s.current_period_start IS NOT NULL AND s.current_period_end IS NOT NULL
      AND s.last_event_at < ${start} AND s.started_at < ${start}::timestamptz - interval '30 days'
      AND (${kind} <> 'downgrade' OR s.plan = 'growth' OR (s.plan = 'scale' AND s.quantity > 1))
    ORDER BY -ln((('x' || substr(md5(s.id || ${kind + isoDay(day)}), 1, 7))::bit(28)::int + 1) / 268435457.0)
      / CASE WHEN ${kind} <> 'cancel' THEN 1 WHEN s.plan = 'starter' THEN 5 WHEN s.plan = 'growth' THEN 3.5 ELSE 1.5 END
    LIMIT 12`;
}

async function freeName(rng: Rng): Promise<string> {
  const names = Array.from({ length: 12 }, () => `${NAMES.a[Math.floor(rng() * 30)]} ${NAMES.b[Math.floor(rng() * 30)]} ${NAMES.c[Math.floor(rng() * 20)]}`);
  const taken = new Set((await db().customer.findMany({ where: { name: { in: names } }, select: { name: true } })).map((c) => c.name));
  return names.find((n) => !taken.has(n)) ?? names[0];
}

function subscription(id: string, customer: string, start: number, periodStart: number, periodEnd: number, p: PriceRow, quantity: number, itemId: string) {
  return {
    id,
    object: "subscription",
    billing_cycle_anchor: sec(start),
    cancel_at: null,
    cancel_at_period_end: false,
    canceled_at: null as number | null,
    cancellation_details: { comment: null, feedback: null as string | null, reason: null as string | null },
    collection_method: "charge_automatically",
    created: sec(start),
    currency: "usd",
    customer,
    ended_at: null as number | null,
    items: {
      object: "list",
      data: [
        {
          id: itemId,
          object: "subscription_item",
          price: {
            id: p.id,
            object: "price",
            active: p.active,
            billing_scheme: "per_unit",
            created: sec(p.created_at.getTime()),
            currency: "usd",
            livemode: false,
            lookup_key: p.lookup_key,
            metadata: { plan: p.plan, version: String(p.version) },
            product: p.product_id,
            recurring: { interval: p.interval, interval_count: 1, usage_type: "licensed" },
            type: "recurring",
            unit_amount: p.unit_amount,
          },
          quantity,
          current_period_start: sec(periodStart),
          current_period_end: sec(periodEnd),
        },
      ],
    },
    livemode: false,
    metadata: {},
    start_date: sec(start),
    status: "active",
  };
}
