// Synthetic, Stripe-shaped billing history for a fictional SaaS ("Quillstack").
// Deterministic: the same seed always produces the same events, ids and numbers.
//
// Planted story (so the agent has something real to find):
//   2026-02-10  Growth monthly list price goes from $49 to $59 (new price object, version 2).
//   2026-03-xx  Existing Growth monthly customers move to $59 at their March renewal.
//               ~23% cancel instead (mostly feedback "too_expensive"), ~8% downgrade to Starter,
//               the rest pay more (which shows up as expansion MRR in the same month).
// Everything else is ordinary SaaS noise: growing signups, early-tenure churn, upgrades,
// downgrades, workspace expansion on Scale, failed payments and win-backs.

export const SEED_WINDOW = {
  start: Date.UTC(2025, 0, 1),
  end: Date.UTC(2026, 11, 21), // data runs through 2026-12-20
  priceAnnounced: Date.UTC(2026, 1, 10),
  priceEffective: Date.UTC(2026, 2, 1),
  shockEnds: Date.UTC(2026, 3, 1),
};

export const API_VERSION = "2026-12-16.endive";
export const DAY = 86_400_000;

export type SeedEvent = {
  id: string;
  object: "event";
  api_version: string;
  created: number;
  livemode: false;
  pending_webhooks: number;
  request: { id: null; idempotency_key: null };
  type: string;
  data: { object: Record<string, unknown>; previous_attributes?: Record<string, unknown> };
};

export type Generated = { events: SeedEvent[]; partitionOf: Map<string, string>; customers: number };

// ---------- deterministic randomness ----------

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export type Rng = () => number;

export function pick<T extends string>(rng: Rng, weights: Record<T, number>): T {
  const entries = Object.entries(weights) as [T, number][];
  let r = rng() * entries.reduce((s, [, w]) => s + w, 0);
  for (const [k, w] of entries) if ((r -= w) <= 0) return k;
  return entries[entries.length - 1][0];
}

const B62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
export function makeIds(rng: Rng) {
  return (prefix: string, len = 14) => {
    let s = prefix + "_1";
    for (let i = 0; i < len; i++) s += B62[Math.floor(rng() * 62)];
    return s;
  };
}

export function addMonths(t: number, n: number): number {
  const d = new Date(t);
  const day = d.getUTCDate();
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, last));
  return target.getTime();
}
export const sec = (t: number) => Math.floor(t / 1000);

// ---------- catalog ----------

type PriceDef = { key: string; plan: "starter" | "growth" | "scale"; interval: "month" | "year"; amount: number; version: number; created: number };

const PRICE_DEFS: PriceDef[] = [
  { key: "starter_month_v1", plan: "starter", interval: "month", amount: 1900, version: 1, created: SEED_WINDOW.start - 20 * DAY },
  { key: "starter_year_v1", plan: "starter", interval: "year", amount: 19000, version: 1, created: SEED_WINDOW.start - 20 * DAY },
  { key: "growth_month_v1", plan: "growth", interval: "month", amount: 4900, version: 1, created: SEED_WINDOW.start - 20 * DAY },
  { key: "growth_year_v1", plan: "growth", interval: "year", amount: 49000, version: 1, created: SEED_WINDOW.start - 20 * DAY },
  { key: "scale_month_v1", plan: "scale", interval: "month", amount: 14900, version: 1, created: SEED_WINDOW.start - 20 * DAY },
  { key: "scale_year_v1", plan: "scale", interval: "year", amount: 149000, version: 1, created: SEED_WINDOW.start - 20 * DAY },
  { key: "growth_month_v2", plan: "growth", interval: "month", amount: 5900, version: 2, created: SEED_WINDOW.priceAnnounced },
];

export const NAMES = {
  a: ["Blue", "Copper", "Silver", "Quiet", "Bright", "North", "Golden", "Hidden", "Little", "Red", "Iron", "Crimson", "Amber", "Swift", "Green", "Misty", "Stone", "Lucky", "Wild", "Clear", "Rapid", "Polar", "Velvet", "Sunny", "Hollow", "Silent", "Brave", "Cedar", "Jade", "Lunar"],
  b: ["Heron", "Harbor", "Lantern", "Orchard", "Falcon", "Summit", "Meadow", "Quarry", "Willow", "Anchor", "Beacon", "Canyon", "Compass", "Ember", "Fjord", "Glacier", "Juniper", "Kestrel", "Lighthouse", "Maple", "Otter", "Pine", "Raven", "Saffron", "Tide", "Thistle", "Valley", "Wren", "Bison", "Comet"],
  c: ["Labs", "Works", "Studio", "Analytics", "Logistics", "Health", "Foods", "Robotics", "Media", "Partners", "Systems", "Supply", "Learning", "Finance", "Bio", "Design", "Legal", "Energy", "Travel", "Games"],
};

export const COUNTRIES = { US: 45, GB: 12, DE: 8, CA: 7, FR: 5, AU: 5, IN: 5, NL: 4, SE: 3, ES: 3, BR: 3 };
export const CHANNELS = { organic: 35, paid_search: 25, referral: 15, partner: 10, outbound: 15 };
export const FEEDBACK = { unused: 28, missing_features: 20, too_expensive: 16, switched_service: 15, too_complex: 6, customer_service: 3, low_quality: 4, other: 8 };
export const SHOCK_FEEDBACK = { too_expensive: 74, switched_service: 10, unused: 8, missing_features: 5, other: 3 };

// ---------- generator ----------

export function generate(seed = 20250101): Generated {
  const ids = makeIds(mulberry32(seed ^ 0x5eed));
  const master = mulberry32(seed);
  const events: SeedEvent[] = [];
  const partitionOf = new Map<string, string>();

  const emit = (partition: string, t: number, type: string, object: Record<string, unknown>, previous?: Record<string, unknown>) => {
    const e: SeedEvent = {
      id: ids("evt", 20),
      object: "event",
      api_version: API_VERSION,
      created: sec(t),
      livemode: false,
      pending_webhooks: 1,
      request: { id: null, idempotency_key: null },
      type,
      data: { object: structuredClone(object), ...(previous ? { previous_attributes: structuredClone(previous) } : {}) },
    };
    events.push(e);
    partitionOf.set(e.id, partition);
  };

  // Prices (products are implied: one per plan).
  const products = { starter: ids("prod"), growth: ids("prod"), scale: ids("prod") };
  const prices = new Map<string, Record<string, unknown>>();
  for (const p of PRICE_DEFS) {
    const obj = {
      id: ids("price", 22),
      object: "price",
      active: true,
      billing_scheme: "per_unit",
      created: sec(p.created),
      currency: "usd",
      livemode: false,
      lookup_key: p.key,
      metadata: { plan: p.plan, version: String(p.version) },
      nickname: `${p.plan[0].toUpperCase()}${p.plan.slice(1)} ${p.interval}ly${p.version > 1 ? ` (v${p.version})` : ""}`,
      product: products[p.plan],
      recurring: { interval: p.interval, interval_count: 1, usage_type: "licensed" },
      type: "recurring",
      unit_amount: p.amount,
    };
    prices.set(p.key, obj);
    emit("_prices", p.created, "price.created", obj);
  }
  const oldGrowth = prices.get("growth_month_v1")!;
  emit("_prices", SEED_WINDOW.priceAnnounced + 1000, "price.updated", { ...oldGrowth, active: false }, { active: true });

  // Signups: ~7.5% month-over-month growth from launch, a little noise.
  const signups: number[] = [];
  for (let m = 0; m < 24; m++) {
    const monthStart = Date.UTC(2025, m, 1);
    const monthEnd = Math.min(Date.UTC(2025, m + 1, 1), SEED_WINDOW.end);
    const frac = (monthEnd - monthStart) / (Date.UTC(2025, m + 1, 1) - monthStart);
    const n = Math.round(33 * Math.pow(1.075, m) * (0.9 + master() * 0.2) * frac);
    for (let i = 0; i < n; i++) signups.push(monthStart + master() * (monthEnd - monthStart));
  }
  signups.sort((a, b) => a - b);

  const usedNames = new Set<string>();
  let invoiceNo = 1000;

  signups.forEach((signupT, idx) => {
    const rng = mulberry32(seed + idx * 7919);
    const customerId = ids("cus");
    let lastT = signupT;
    const at = (t: number) => (lastT = Math.max(t, lastT + 1000));
    const send = (t: number, type: string, obj: Record<string, unknown>, prev?: Record<string, unknown>) => emit(customerId, at(t), type, obj, prev);

    // Customer
    let company = "";
    do company = `${NAMES.a[Math.floor(rng() * 30)]} ${NAMES.b[Math.floor(rng() * 30)]} ${NAMES.c[Math.floor(rng() * 20)]}`;
    while (usedNames.has(company));
    usedNames.add(company);
    const channel = pick(rng, CHANNELS);
    const customer = {
      id: customerId,
      object: "customer",
      address: { country: pick(rng, COUNTRIES) },
      created: sec(signupT),
      currency: "usd",
      description: "Fictional customer (synthetic demo data)",
      email: `billing@${company.toLowerCase().replace(/[^a-z]+/g, "-")}.example`,
      livemode: false,
      metadata: { company, acquisition_channel: channel, fictional: "true" },
      name: company,
    };
    send(signupT, "customer.created", customer);

    const growthWeight = signupT >= SEED_WINDOW.priceAnnounced ? 29 : 35;
    let plan = pick(rng, { starter: 55, growth: growthWeight, scale: 10 }) as PriceDef["plan"];
    const annualShare = { starter: 0.18, growth: 0.28, scale: 0.4 }[plan];
    let interval: "month" | "year" = rng() < annualShare ? "year" : "month";

    const priceFor = (p: PriceDef["plan"], iv: "month" | "year", t: number) =>
      prices.get(p === "growth" && iv === "month" && t >= SEED_WINDOW.priceAnnounced ? "growth_month_v2" : `${p}_${iv}_v1`)!;

    let start = signupT;
    // Each pass through this loop is one subscription (the first one, then any win-backs).
    for (;;) {
      let price = priceFor(plan, interval, start);
      let qty = plan === "scale" ? 1 + Math.floor(rng() * 3) : 1;
      let periodStart = start;
      let periodEnd = addMonths(start, interval === "month" ? 1 : 12);
      const sub = {
        id: ids("sub"),
        object: "subscription",
        billing_cycle_anchor: sec(start),
        cancel_at: null as number | null,
        cancel_at_period_end: false,
        canceled_at: null as number | null,
        cancellation_details: { comment: null, feedback: null as string | null, reason: null as string | null },
        collection_method: "charge_automatically",
        created: sec(start),
        currency: "usd",
        customer: customerId,
        ended_at: null as number | null,
        items: {
          object: "list",
          data: [
            {
              id: ids("si"),
              object: "subscription_item",
              price,
              quantity: qty,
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
      const item = sub.items.data[0];
      const setPrice = (p: Record<string, unknown>, q: number) => {
        price = p;
        qty = q;
        item.price = p;
        item.quantity = q;
      };
      const invoice = (t: number, reason: string, paid: boolean) => {
        const amount = (price.unit_amount as number) * qty;
        send(t, paid ? "invoice.paid" : "invoice.payment_failed", {
          id: ids("in"),
          object: "invoice",
          amount_due: amount,
          amount_paid: paid ? amount : 0,
          amount_remaining: paid ? 0 : amount,
          attempt_count: paid ? 1 : 3,
          billing_reason: reason,
          created: sec(t),
          currency: "usd",
          customer: customerId,
          livemode: false,
          number: `QS-${++invoiceNo}`,
          parent: { type: "subscription_details", subscription_details: { subscription: sub.id } },
          period_start: sec(periodStart),
          period_end: sec(periodEnd),
          status: paid ? "paid" : "open",
          status_transitions: { finalized_at: sec(t), paid_at: paid ? sec(t) : null },
          subscription: sub.id,
        });
      };

      send(start + 2000, "customer.subscription.created", sub);
      invoice(start + 4000, "subscription_create", true);

      let endedAt: number | null = null;
      let renewals = 0;
      while (endedAt == null) {
        const months = interval === "month" ? 1 : 12;
        // Plan changes can happen at most once a month inside the period.
        for (let m = 0; m < months; m++) {
          const t = addMonths(periodStart, m) + (3 + rng() * 22) * DAY;
          if (t >= periodEnd || t >= SEED_WINDOW.end) break;
          const scaleRate = interval === "year" ? 0.5 : 1;
          const r = rng() / scaleRate;
          const prevItems = { items: { data: [{ ...item }] } };
          let changed = false;
          if (plan === "starter" && r < 0.014) {
            plan = "growth";
            setPrice(priceFor("growth", interval, t), 1);
            changed = true;
          } else if (plan === "starter" && r < 0.016) {
            plan = "scale";
            setPrice(priceFor("scale", interval, t), 1);
            changed = true;
          } else if (plan === "growth" && r < 0.009) {
            plan = "scale";
            setPrice(priceFor("scale", interval, t), 1 + Math.floor(rng() * 2));
            changed = true;
          } else if (plan === "growth" && r < 0.013) {
            plan = "starter";
            setPrice(priceFor("starter", interval, t), 1);
            changed = true;
          } else if (plan === "scale" && r < 0.035) {
            setPrice(price, qty + (rng() < 0.75 ? 1 : 2));
            changed = true;
          } else if (plan === "scale" && qty > 1 && r < 0.047) {
            setPrice(price, qty - 1);
            changed = true;
          } else if (plan === "scale" && r < 0.05) {
            plan = "growth";
            setPrice(priceFor("growth", interval, t), 1);
            changed = true;
          }
          if (changed) send(t, "customer.subscription.updated", sub, prevItems);
        }

        if (periodEnd >= SEED_WINDOW.end) break; // still active at the end of the data
        renewals++;

        // Renewal decision.
        const onOldGrowth = price.lookup_key === "growth_month_v1";
        const shock = onOldGrowth && periodEnd >= SEED_WINDOW.priceEffective && periodEnd < SEED_WINDOW.shockEnds;
        let churnP: number;
        if (interval === "year") churnP = 0.12;
        else {
          churnP = { starter: 0.048, growth: 0.03, scale: 0.016 }[plan];
          if (renewals === 1) churnP *= 1.6;
          else if (renewals === 2) churnP *= 1.25;
          if (channel === "paid_search") churnP *= 1.25;
          if (channel === "referral" || channel === "partner") churnP *= 0.75;
          if (plan === "growth" && periodEnd >= SEED_WINDOW.shockEnds) churnP *= 1.2;
          if (shock) churnP = 0.23;
        }
        const r = rng();
        if (r < 0.007 && interval === "month" && !shock) {
          // Involuntary churn: the card fails, dunning gives up a week or two later.
          invoice(periodEnd + 1000, "subscription_cycle", false);
          send(periodEnd + 2000, "customer.subscription.updated", { ...sub, status: "past_due" }, { status: "active" });
          sub.status = "past_due";
          const end = periodEnd + (7 + rng() * 7) * DAY;
          if (end >= SEED_WINDOW.end) break;
          Object.assign(sub, { status: "canceled", canceled_at: sec(end), ended_at: sec(end) });
          sub.cancellation_details = { comment: null, feedback: null, reason: "payment_failed" };
          send(end, "customer.subscription.deleted", sub);
          endedAt = end;
        } else if (r < 0.007 + churnP) {
          // Voluntary churn: cancel during the period, effective at period end.
          const earliest = shock ? SEED_WINDOW.priceAnnounced : periodStart + DAY;
          const requested = Math.max(earliest, periodEnd - (2 + rng() * 18) * DAY, lastT + 1000);
          const feedback = shock ? pick(rng, SHOCK_FEEDBACK) : pick(rng, FEEDBACK);
          if (requested < periodEnd) {
            const prev = { cancel_at_period_end: false, cancel_at: null, canceled_at: null };
            Object.assign(sub, { cancel_at_period_end: true, cancel_at: sec(periodEnd), canceled_at: sec(requested) });
            sub.cancellation_details = { comment: null, feedback, reason: "cancellation_requested" };
            send(requested, "customer.subscription.updated", sub, prev);
          }
          Object.assign(sub, { status: "canceled", ended_at: sec(periodEnd) });
          sub.cancellation_details = { comment: null, feedback, reason: "cancellation_requested" };
          send(periodEnd, "customer.subscription.deleted", sub);
          endedAt = periodEnd;
        } else {
          // Renew. Old Growth monthly prices roll onto v2 from March 2026; some downgrade instead.
          const prev = { items: { data: [{ ...item }] } };
          periodStart = periodEnd;
          periodEnd = addMonths(periodStart, interval === "month" ? 1 : 12);
          item.current_period_start = sec(periodStart);
          item.current_period_end = sec(periodEnd);
          if (onOldGrowth && periodStart >= SEED_WINDOW.priceEffective) {
            if (shock && rng() < 0.08 / 0.77) {
              plan = "starter";
              setPrice(prices.get("starter_month_v1")!, 1);
            } else setPrice(prices.get("growth_month_v2")!, 1);
          }
          send(periodStart + 1000, "customer.subscription.updated", sub, prev);
          invoice(periodStart + 2000, "subscription_cycle", true);
        }
      }

      if (endedAt == null) break;
      // Win-back: a small chance each month for a year after churning.
      let back: number | null = null;
      for (let j = 1; j <= 12; j++) {
        const t = addMonths(endedAt, j) - rng() * 20 * DAY;
        if (t >= SEED_WINDOW.end) break;
        if (rng() < 0.022) {
          back = Math.max(t, lastT + DAY);
          break;
        }
      }
      if (back == null || back >= SEED_WINDOW.end) break;
      start = back;
      plan = rng() < 0.7 ? plan : "starter";
      interval = "month";
    }
  });

  events.sort((a, b) => a.created - b.created || (partitionOf.get(a.id)! < partitionOf.get(b.id)! ? -1 : 1));
  return { events, partitionOf, customers: signups.length };
}

