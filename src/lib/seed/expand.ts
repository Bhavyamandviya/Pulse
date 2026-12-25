// The second half of the Quillstack demo data, layered on top of generate.ts without changing it.
// Deterministic, like the base set, and additive: different customers and ids, the same price
// objects. Ingesting it into a database that already holds the base set only adds rows.
//
// What it adds:
//   - A private-beta cohort from July 2024 on founding prices (Starter $15, Growth $39 monthly,
//     price version 0), grandfathered: the March 2026 Growth increase never reaches them.
//   - About 1,600 more self-serve customers over 2025-2026, behaving like the base set.
//   - Enterprise: a sales-led annual plan launched September 2025 ($11,880 a year per unit),
//     invoiced with net-30 terms. Scale customers upgrade into it; outbound deals sign directly.
//   - Monthly customers switching to annual billing at a renewal.
//   - Dunning: a renewal payment fails, the subscription goes past_due, and most recover on a
//     retry a few days later; the rest are canceled for payment_failed.
//   - Refunds and credits as Stripe credit notes: refunds for customers who cancel in their first
//     months, the odd duplicate charge, and a planted spike of service credits after an outage on
//     14 July 2026 (memo "Service credit: 14 July 2026 outage").

import {
  addMonths,
  CHANNELS,
  COUNTRIES,
  DAY,
  FEEDBACK,
  generate,
  makeIds,
  mulberry32,
  NAMES,
  pick,
  sec,
  SEED_WINDOW,
  SHOCK_FEEDBACK,
  API_VERSION,
  type Generated,
  type Rng,
  type SeedEvent,
} from "./generate";

export const EXPANSION_WINDOW = {
  foundingPricesCreated: Date.UTC(2024, 5, 17),
  betaStart: Date.UTC(2024, 6, 1),
  betaEnd: SEED_WINDOW.start, // public launch, when the base set's signups begin
  enterprisePriceCreated: Date.UTC(2025, 7, 25),
  enterpriseLaunch: Date.UTC(2025, 8, 1),
  outage: Date.UTC(2026, 6, 14, 6),
};

const OUTAGE_MEMO = "Service credit: 14 July 2026 outage";

type Plan = "starter" | "growth" | "scale" | "enterprise";
type Interval = "month" | "year";
type Kind = "beta" | "self_serve" | "enterprise";
type Obj = Record<string, unknown>;

export function generateExpansion(seed = 20260701): Generated {
  // The base set, only to reuse its price objects and keep company names unique across both sets.
  const base = generate();
  const prices = new Map<string, Obj>();
  const usedNames = new Set<string>();
  for (const e of base.events) {
    const o = e.data.object;
    if (e.type === "price.created") prices.set(String(o.lookup_key), o);
    if (e.type === "customer.created") usedNames.add(String(o.name));
  }

  const ids = makeIds(mulberry32(seed ^ 0x5eed));
  const master = mulberry32(seed);
  const events: SeedEvent[] = [];
  const partitionOf = new Map<string, string>();
  const emit = (partition: string, t: number, type: string, object: Obj, previous?: Obj) => {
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

  // ---------- new prices ----------
  const productOf = (key: string) => prices.get(key)!.product as string;
  const products: Record<Plan, string> = {
    starter: productOf("starter_month_v1"),
    growth: productOf("growth_month_v1"),
    scale: productOf("scale_month_v1"),
    enterprise: ids("prod"),
  };
  const newPrice = (key: string, plan: Plan, interval: Interval, amount: number, version: number, created: number, nickname: string) => {
    const obj = {
      id: ids("price", 22),
      object: "price",
      active: true,
      billing_scheme: "per_unit",
      created: sec(created),
      currency: "usd",
      livemode: false,
      lookup_key: key,
      metadata: { plan, version: String(version) },
      nickname,
      product: products[plan],
      recurring: { interval, interval_count: 1, usage_type: "licensed" },
      type: "recurring",
      unit_amount: amount,
    };
    prices.set(key, obj);
    emit("_prices", created, "price.created", obj);
  };
  newPrice("starter_month_founding", "starter", "month", 1500, 0, EXPANSION_WINDOW.foundingPricesCreated, "Starter monthly (founding)");
  newPrice("growth_month_founding", "growth", "month", 3900, 0, EXPANSION_WINDOW.foundingPricesCreated + 1000, "Growth monthly (founding)");
  newPrice("enterprise_year_v1", "enterprise", "year", 1188000, 1, EXPANSION_WINDOW.enterprisePriceCreated, "Enterprise yearly");

  const priceFor = (plan: Plan, interval: Interval, t: number, founding: boolean) => {
    if (plan === "enterprise") return prices.get("enterprise_year_v1")!;
    if (founding && interval === "month" && plan !== "scale") return prices.get(`${plan}_month_founding`)!;
    if (plan === "growth" && interval === "month" && t >= SEED_WINDOW.priceAnnounced) return prices.get("growth_month_v2")!;
    return prices.get(`${plan}_${interval}_v1`)!;
  };

  // ---------- signups ----------
  const signups: { t: number; kind: Kind }[] = [];
  for (let i = 0; i < 6; i++) {
    const ms = Date.UTC(2024, 6 + i, 1);
    const me = Date.UTC(2024, 7 + i, 1);
    const n = Math.round((8 + 3 * i) * (0.9 + master() * 0.2));
    for (let k = 0; k < n; k++) signups.push({ t: ms + master() * (me - ms), kind: "beta" });
  }
  for (let m = 0; m < 24; m++) {
    const ms = Date.UTC(2025, m, 1);
    const me = Math.min(Date.UTC(2025, m + 1, 1), SEED_WINDOW.end);
    const frac = (me - ms) / (Date.UTC(2025, m + 1, 1) - ms);
    const n = Math.round(28 * Math.pow(1.07, m) * (0.9 + master() * 0.2) * frac);
    for (let k = 0; k < n; k++) signups.push({ t: ms + master() * (me - ms), kind: "self_serve" });
    if (ms >= EXPANSION_WINDOW.enterpriseLaunch) {
      const e = Math.round((1 + master() * 2) * frac);
      for (let k = 0; k < e; k++) signups.push({ t: ms + master() * (me - ms), kind: "enterprise" });
    }
  }
  signups.sort((a, b) => a.t - b.t);

  let invoiceNo = 50000;
  let creditNo = 0;

  signups.forEach(({ t: signupT, kind }, idx) => {
    const rng: Rng = mulberry32(seed + idx * 7919 + 17);
    const customerId = ids("cus");
    let lastT = signupT;
    const at = (t: number) => (lastT = Math.max(t, lastT + 1000));
    const send = (t: number, type: string, obj: Obj, prev?: Obj) => emit(customerId, at(t), type, obj, prev);

    let company = "";
    do company = `${NAMES.a[Math.floor(rng() * 30)]} ${NAMES.b[Math.floor(rng() * 30)]} ${NAMES.c[Math.floor(rng() * 20)]}`;
    while (usedNames.has(company));
    usedNames.add(company);
    const channel =
      kind === "beta"
        ? pick(rng, { referral: 35, organic: 30, partner: 15, outbound: 20 })
        : kind === "enterprise"
          ? pick(rng, { outbound: 60, partner: 25, referral: 15 })
          : pick(rng, CHANNELS);
    send(signupT, "customer.created", {
      id: customerId,
      object: "customer",
      address: { country: pick(rng, COUNTRIES) },
      created: sec(signupT),
      currency: "usd",
      description: "Fictional customer (synthetic demo data)",
      email: `billing@${company.toLowerCase().replace(/[^a-z]+/g, "-")}.example`,
      livemode: false,
      metadata: { company, acquisition_channel: channel, fictional: "true", ...(kind === "beta" ? { cohort: "founding_beta" } : {}) },
      name: company,
    });

    let plan: Plan =
      kind === "beta"
        ? pick(rng, { starter: 45, growth: 55 })
        : kind === "enterprise"
          ? "enterprise"
          : pick(rng, { starter: 55, growth: signupT >= SEED_WINDOW.priceAnnounced ? 29 : 35, scale: 10 });
    let interval: Interval =
      kind === "beta" ? "month" : kind === "enterprise" ? "year" : rng() < { starter: 0.18, growth: 0.28, scale: 0.4, enterprise: 1 }[plan] ? "year" : "month";
    let founding = kind === "beta";

    let start = signupT;
    for (;;) {
      let price = priceFor(plan, interval, start, founding);
      let qty = plan === "scale" ? 1 + Math.floor(rng() * 3) : plan === "enterprise" ? (rng() < 0.7 ? 1 : rng() < 0.85 ? 2 : 3) : 1;
      let periodStart = start;
      let periodEnd = addMonths(start, interval === "month" ? 1 : 12);
      const invoiced = () => plan === "enterprise";
      const sub = {
        id: ids("sub"),
        object: "subscription",
        billing_cycle_anchor: sec(start),
        cancel_at: null as number | null,
        cancel_at_period_end: false,
        canceled_at: null as number | null,
        cancellation_details: { comment: null, feedback: null as string | null, reason: null as string | null },
        collection_method: invoiced() ? "send_invoice" : "charge_automatically",
        created: sec(start),
        currency: "usd",
        customer: customerId,
        days_until_due: invoiced() ? 30 : null,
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
      const setPrice = (p: Obj, q: number) => {
        price = p;
        qty = q;
        item.price = p;
        item.quantity = q;
      };
      const setPeriod = (s: number, e: number) => {
        periodStart = s;
        periodEnd = e;
        item.current_period_start = sec(s);
        item.current_period_end = sec(e);
      };

      // The latest invoice, so credit notes can point at it.
      const last: { invoice: Obj | null } = { invoice: null };
      const invoiceObj = (t: number, reason: string, amount: number) => ({
        id: ids("in"),
        object: "invoice",
        amount_due: amount,
        amount_paid: 0,
        amount_remaining: amount,
        attempt_count: 0,
        billing_reason: reason,
        collection_method: sub.collection_method,
        created: sec(t),
        currency: "usd",
        customer: customerId,
        due_date: invoiced() ? sec(t + 30 * DAY) : null,
        livemode: false,
        number: `QS-${++invoiceNo}`,
        parent: { type: "subscription_details", subscription_details: { subscription: sub.id } },
        period_start: sec(periodStart),
        period_end: sec(periodEnd),
        status: "open",
        status_transitions: { finalized_at: sec(t), paid_at: null as number | null },
        subscription: sub.id,
      });
      const markPaid = (inv: Obj, t: number, attempts: number) => {
        Object.assign(inv, { amount_paid: inv.amount_due, amount_remaining: 0, attempt_count: attempts, status: "paid" });
        (inv.status_transitions as Obj).paid_at = sec(t);
        send(t, "invoice.paid", inv);
        last.invoice = { ...inv };
      };
      /** Bill the current period: card payments are paid at once, Enterprise invoices on net-30 terms. */
      const bill = (t: number, reason: string, amount = (price.unit_amount as number) * qty) => {
        const inv = invoiceObj(t, reason, amount);
        if (invoiced()) {
          send(t, "invoice.finalized", inv);
          markPaid(inv, t + (6 + rng() * 30) * DAY, 0);
        } else markPaid(inv, t, 1);
        return inv;
      };
      const credit = (t: number, inv: Obj | null, amount: number, reason: string | null, memo: string) => {
        if (!inv || amount <= 0 || t >= SEED_WINDOW.end) return;
        send(t, "credit_note.created", {
          id: ids("cn"),
          object: "credit_note",
          amount,
          created: sec(t),
          currency: "usd",
          customer: customerId,
          invoice: inv.id,
          livemode: false,
          memo,
          number: `${inv.number}-CN-${String(++creditNo).padStart(5, "0")}`,
          reason,
          refunds: [{ amount_refunded: amount, refund: ids("re") }],
          status: "issued",
          subtotal: amount,
          total: amount,
          type: "post_payment",
        });
      };

      send(start + 2000, "customer.subscription.created", sub);
      bill(start + 4000, "subscription_create");

      let endedAt: number | null = null;
      let renewals = 0;
      while (endedAt == null) {
        // Inside the period: at most one change a month, plus the outage credit.
        for (let m = 0; ; m++) {
          const monthStart = addMonths(periodStart, m);
          if (monthStart >= periodEnd || monthStart >= SEED_WINDOW.end) break;
          const outageMonth = EXPANSION_WINDOW.outage >= monthStart && EXPANSION_WINDOW.outage < addMonths(monthStart, 1);
          if (outageMonth && plan !== "starter") {
            const p = { growth: 0.3, scale: 0.5, enterprise: 0.8, starter: 0 }[plan];
            if (rng() < p) {
              const monthly = ((price.unit_amount as number) * qty) / (interval === "year" ? 12 : 1);
              credit(EXPANSION_WINDOW.outage + (1 + rng() * 9) * DAY, last.invoice, Math.round(monthly * (plan === "enterprise" ? 0.5 : 0.25)), null, OUTAGE_MEMO);
            }
          }
          const t = monthStart + (3 + rng() * 22) * DAY;
          if (t >= periodEnd || t >= SEED_WINDOW.end) break;
          const r = rng() / (interval === "year" && plan !== "enterprise" ? 0.5 : 1);
          const prev = { items: { data: [{ ...item }] } };
          let changed = false;
          if (plan === "starter" && r < 0.014) {
            plan = "growth";
            setPrice(priceFor("growth", interval, t, founding), 1);
            changed = true;
          } else if (plan === "starter" && r < 0.016) {
            plan = "scale";
            setPrice(priceFor("scale", interval, t, founding), 1);
            changed = true;
          } else if (plan === "growth" && r < 0.009) {
            plan = "scale";
            setPrice(priceFor("scale", interval, t, founding), 1 + Math.floor(rng() * 2));
            changed = true;
          } else if (plan === "growth" && r < 0.013) {
            plan = "starter";
            setPrice(priceFor("starter", interval, t, founding), 1);
            changed = true;
          } else if (plan === "scale" && r < 0.035) {
            setPrice(price, qty + (rng() < 0.75 ? 1 : 2));
            changed = true;
          } else if (plan === "scale" && qty > 1 && r < 0.047) {
            setPrice(price, qty - 1);
            changed = true;
          } else if (plan === "scale" && r < 0.05) {
            plan = "growth";
            setPrice(priceFor("growth", interval, t, founding), 1);
            changed = true;
          } else if (plan === "scale" && t >= EXPANSION_WINDOW.enterpriseLaunch && r < 0.05 + 0.007 * qty) {
            // Sales-assisted upgrade to Enterprise: a new annual term starts today, invoiced.
            plan = "enterprise";
            interval = "year";
            setPrice(priceFor("enterprise", "year", t, false), qty >= 3 ? 2 : 1);
            sub.collection_method = "send_invoice";
            Object.assign(sub, { days_until_due: 30 });
            setPeriod(t, addMonths(t, 12));
            send(t, "customer.subscription.updated", sub, prev);
            bill(t + 2000, "subscription_update");
            m = -1; // restart the month walk inside the new annual period
            continue;
          } else if (plan === "enterprise" && r < 0.012) {
            setPrice(price, qty + 1);
            changed = true;
          } else if (plan === "enterprise" && qty > 1 && r < 0.018) {
            setPrice(price, qty - 1);
            changed = true;
          }
          if (changed) send(t, "customer.subscription.updated", sub, prev);
        }

        if (periodEnd >= SEED_WINDOW.end) break;
        renewals++;

        const onOldGrowth = price.lookup_key === "growth_month_v1";
        const shock = onOldGrowth && periodEnd >= SEED_WINDOW.priceEffective && periodEnd < SEED_WINDOW.shockEnds;
        let churnP: number;
        if (plan === "enterprise") churnP = 0.08;
        else if (interval === "year") churnP = 0.12;
        else {
          churnP = { starter: 0.048, growth: 0.03, scale: 0.016 }[plan];
          if (renewals === 1) churnP *= 1.6;
          else if (renewals === 2) churnP *= 1.25;
          if (channel === "paid_search") churnP *= 1.25;
          if (channel === "referral" || channel === "partner") churnP *= 0.75;
          if (founding) churnP *= 0.6;
          if (plan === "growth" && !founding && periodEnd >= SEED_WINDOW.shockEnds) churnP *= 1.2;
          if (shock) churnP = 0.23;
        }

        // Card renewals can fail; dunning retries for up to three weeks.
        const failed = interval === "month" && !invoiced() && !shock && rng() < 0.032;
        const r = rng();
        if (failed) {
          const prev = { status: "active", items: { data: [{ ...item }] } };
          setPeriod(periodEnd, addMonths(periodEnd, 1));
          sub.status = "past_due";
          send(periodStart + 1000, "customer.subscription.updated", sub, prev);
          const inv = invoiceObj(periodStart + 2000, "subscription_cycle", (price.unit_amount as number) * qty);
          inv.attempt_count = 1;
          send(periodStart + 2000, "invoice.payment_failed", inv);
          if (rng() < 0.7) {
            const t = periodStart + (1 + rng() * 9) * DAY;
            if (t >= SEED_WINDOW.end) break;
            markPaid(inv, t, 2 + Math.floor(rng() * 3));
            sub.status = "active";
            send(t + 1000, "customer.subscription.updated", sub, { status: "past_due" });
          } else {
            const end = periodStart + (14 + rng() * 7) * DAY;
            if (end >= SEED_WINDOW.end) break;
            inv.attempt_count = 4;
            send(end - 2000, "invoice.payment_failed", inv);
            Object.assign(sub, { status: "canceled", canceled_at: sec(end), ended_at: sec(end) });
            sub.cancellation_details = { comment: null, feedback: null, reason: "payment_failed" };
            send(end, "customer.subscription.deleted", sub);
            endedAt = end;
          }
        } else if (r < churnP) {
          const feedback = shock ? pick(rng, SHOCK_FEEDBACK) : pick(rng, FEEDBACK);
          const earliest = shock ? SEED_WINDOW.priceAnnounced : periodStart + DAY;
          const requested = Math.max(earliest, periodEnd - (2 + rng() * 18) * DAY, lastT + 1000);
          if (interval === "month" && renewals <= 2 && !shock && rng() < 0.3 && requested < periodEnd) {
            // Early regret: cancel now and get this month's payment back.
            Object.assign(sub, { status: "canceled", canceled_at: sec(requested), ended_at: sec(requested) });
            sub.cancellation_details = { comment: null, feedback, reason: "cancellation_requested" };
            send(requested, "customer.subscription.deleted", sub);
            credit(requested + 60_000, last.invoice, (last.invoice?.amount_paid as number) ?? 0, "product_unsatisfactory", "Refund on cancellation");
            endedAt = requested;
          } else {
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
          }
        } else {
          // Renew. Old Growth monthly rolls onto v2 from March 2026 (founding prices never do), and
          // some settled monthly customers switch to annual billing.
          const prev = { items: { data: [{ ...item }] } };
          const toAnnual = interval === "month" && plan !== "enterprise" && renewals >= 3 && !shock && rng() < 0.02;
          if (toAnnual) {
            interval = "year";
            founding = false;
            setPrice(priceFor(plan, "year", periodEnd, false), qty);
          } else if (onOldGrowth && periodEnd >= SEED_WINDOW.priceEffective) {
            if (shock && rng() < 0.08 / 0.77) {
              plan = "starter";
              setPrice(prices.get("starter_month_v1")!, 1);
            } else setPrice(prices.get("growth_month_v2")!, 1);
          }
          setPeriod(periodEnd, addMonths(periodEnd, interval === "month" ? 1 : 12));
          send(periodStart + 1000, "customer.subscription.updated", sub, prev);
          const inv = bill(periodStart + 2000, "subscription_cycle");
          if (!invoiced() && rng() < 0.004) credit(periodStart + (1 + rng() * 2) * DAY, inv, inv.amount_due as number, "duplicate", "Duplicate charge refunded");
        }
      }

      if (endedAt == null || plan === "enterprise") break;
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
      founding = false; // founding prices are for the original subscription only
    }
  });

  // Net-30 payments can fall after the data ends: move those between their invoice and the end.
  // Adjusted here rather than in bill() so that ids and every other event stay exactly the same.
  const end = sec(SEED_WINDOW.end);
  for (const e of events) {
    if (e.created < end) continue;
    const inv = e.data.object;
    const issued = inv.created as number;
    e.created = issued + Math.floor((end - issued) * 0.6);
    (inv.status_transitions as Obj).paid_at = e.created;
  }

  events.sort((a, b) => a.created - b.created || (partitionOf.get(a.id)! < partitionOf.get(b.id)! ? -1 : 1));
  return { events, partitionOf, customers: signups.length };
}
