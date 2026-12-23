import Stripe from "stripe";
import { stripeWebhookSecret } from "@/lib/secrets";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import type { MovementKind } from "@/generated/prisma/enums";
import { mrrCents, planOf } from "./catalog";
import { db } from "./db";

// Stripe webhook ingestion. Used by POST /api/webhooks/stripe and by the seed script, so the
// synthetic history goes through exactly the code path a real Stripe test-mode event does.
//
// 1. Verify the signature (Stripe's SDK, against STRIPE_WEBHOOK_SECRET).
// 2. In one transaction: insert the raw event keyed by its id (ON CONFLICT DO NOTHING = idempotent),
//    lock the customer row, apply the event to customers / prices / subscriptions / invoices, and
//    derive an MRR movement whenever the customer's total MRR changed.
// 3. Any error rolls the whole transaction back, including the event row, so Stripe's retry
//    gets a clean second attempt.

type Tx = Prisma.TransactionClient;

export type IngestOutcome =
  | { ok: true; duplicate: true; eventId: string }
  | { ok: true; duplicate: false; eventId: string; status: "processed" | "ignored"; note?: string; movement?: MovementKind };

export type WebhookResponse = { status: number; body: Record<string, unknown> };

/** Verify and ingest one raw webhook delivery. Never throws: maps failures to HTTP statuses. */
export async function handleStripeWebhook(rawBody: string, signature: string | null): Promise<WebhookResponse> {
  const secret = stripeWebhookSecret();
  if (!secret) return { status: 500, body: { error: "STRIPE_WEBHOOK_SECRET is not configured" } };
  if (!signature) return { status: 400, body: { error: "Missing Stripe-Signature header" } };

  let event: Stripe.Event;
  try {
    event = Stripe.webhooks.constructEvent(rawBody, signature, secret);
  } catch (err) {
    return { status: 400, body: { error: `Signature verification failed: ${(err as Error).message.split("\n")[0]}` } };
  }

  try {
    const outcome = await ingestEvent(event);
    return { status: 200, body: { received: true, ...outcome } };
  } catch (err) {
    console.error(`[webhook] ${event.id} (${event.type}) failed:`, err);
    // 5xx tells Stripe to retry later; the transaction was rolled back, so the retry starts clean.
    return { status: 500, body: { error: "Processing failed; will be retried", eventId: event.id } };
  }
}

/** Idempotently apply one (already verified) Stripe event. */
export async function ingestEvent(event: Stripe.Event): Promise<IngestOutcome> {
  return db().$transaction(
    async (tx) => {
      const inserted = await tx.stripeEvent.createMany({
        data: {
          id: event.id,
          type: event.type,
          apiVersion: event.api_version ?? null,
          livemode: event.livemode,
          createdAt: new Date(event.created * 1000),
          status: "processed",
          payload: event as unknown as Prisma.InputJsonValue,
        },
        skipDuplicates: true,
      });
      if (inserted.count === 0) return { ok: true, duplicate: true, eventId: event.id } as const;

      const result = await apply(tx, event);
      await tx.stripeEvent.update({
        where: { id: event.id },
        data: { status: result.status, note: result.note ?? null, processedAt: new Date() },
      });
      return { ok: true, duplicate: false, eventId: event.id, ...result } as const;
    },
    { timeout: 15000 },
  );
}

// ---------- Payload shapes ----------
// Parsed with zod rather than trusted: we read only the fields we need, and older or newer
// Stripe API versions that move a field around fail loudly instead of writing garbage.

const idOf = z.union([z.string(), z.object({ id: z.string() }).transform((o) => o.id)]);
const ts = z.number().int();

const PriceObj = z.object({
  id: z.string(),
  product: idOf.nullish(),
  unit_amount: z.number().int().nullish(),
  currency: z.string().default("usd"),
  lookup_key: z.string().nullish(),
  nickname: z.string().nullish(),
  active: z.boolean().default(true),
  created: ts,
  recurring: z.object({ interval: z.string(), interval_count: z.number().int().default(1) }).nullish(),
  metadata: z.record(z.string(), z.string()).nullish(),
});

const CustomerObj = z.object({
  id: z.string(),
  email: z.string().nullish(),
  name: z.string().nullish(),
  created: ts,
  address: z.object({ country: z.string().nullish() }).nullish(),
  metadata: z.record(z.string(), z.string()).nullish(),
});

const SubscriptionObj = z.object({
  id: z.string(),
  customer: idOf,
  status: z.string(),
  created: ts,
  start_date: ts.nullish(),
  cancel_at_period_end: z.boolean().default(false),
  canceled_at: ts.nullish(),
  ended_at: ts.nullish(),
  cancellation_details: z.object({ reason: z.string().nullish(), feedback: z.string().nullish() }).nullish(),
  current_period_start: ts.nullish(),
  current_period_end: ts.nullish(),
  items: z.object({
    data: z
      .array(
        z.object({
          quantity: z.number().int().nullish(),
          current_period_start: ts.nullish(),
          current_period_end: ts.nullish(),
          price: PriceObj,
        }),
      )
      .min(1),
  }),
});

const InvoiceObj = z.object({
  id: z.string(),
  customer: idOf,
  status: z.string().nullish(),
  billing_reason: z.string().nullish(),
  amount_due: z.number().int(),
  amount_paid: z.number().int(),
  currency: z.string().default("usd"),
  created: ts,
  period_start: ts.nullish(),
  period_end: ts.nullish(),
  status_transitions: z.object({ paid_at: ts.nullish() }).nullish(),
  // The subscription id moved in Stripe API 2025-03-31 (basil); accept both places.
  subscription: idOf.nullish(),
  parent: z.object({ subscription_details: z.object({ subscription: idOf.nullish() }).nullish() }).nullish(),
});

const CreditNoteObj = z.object({
  id: z.string(),
  customer: idOf,
  invoice: idOf.nullish(),
  amount: z.number().int(),
  currency: z.string().default("usd"),
  reason: z.string().nullish(),
  memo: z.string().nullish(),
  type: z.string().nullish(),
  status: z.string().default("issued"),
  created: ts,
});

const d = (s: number | null | undefined) => (s == null ? null : new Date(s * 1000));
const monthStart = (t: Date) => new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), 1));

type Applied = { status: "processed" | "ignored"; note?: string; movement?: MovementKind };

async function apply(tx: Tx, event: Stripe.Event): Promise<Applied> {
  const obj = event.data.object;
  switch (event.type) {
    case "customer.created":
    case "customer.updated":
      await upsertCustomer(tx, CustomerObj.parse(obj));
      return { status: "processed" };
    case "price.created":
    case "price.updated":
      await upsertPrice(tx, PriceObj.parse(obj));
      return { status: "processed" };
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
      return applySubscription(tx, event, SubscriptionObj.parse(obj));
    case "invoice.paid":
    case "invoice.payment_failed":
    case "invoice.finalized":
      await upsertInvoice(tx, InvoiceObj.parse(obj));
      return { status: "processed" };
    case "credit_note.created":
    case "credit_note.updated":
    case "credit_note.voided":
      await upsertCreditNote(tx, CreditNoteObj.parse(obj));
      return { status: "processed" };
    default:
      return { status: "ignored", note: `No handler for ${event.type}` };
  }
}

async function upsertCustomer(tx: Tx, c: z.infer<typeof CustomerObj>) {
  const data = {
    email: c.email ?? null,
    name: c.name ?? null,
    company: c.metadata?.company ?? c.name ?? null,
    country: c.address?.country ?? null,
    acquisitionChannel: c.metadata?.acquisition_channel ?? null,
  };
  await tx.customer.upsert({ where: { id: c.id }, create: { id: c.id, createdAt: d(c.created)!, ...data }, update: data });
}

/** Events can arrive before customer.created (Stripe does not guarantee order): create a stub. */
async function ensureCustomer(tx: Tx, id: string, createdAt: Date) {
  await tx.customer.upsert({ where: { id }, create: { id, createdAt }, update: {} });
}

/** metadata.version as an integer; 0 is a real version (founding prices), anything unparsable is 1. */
function versionOf(v: string | undefined): number {
  const n = Number(v ?? 1);
  return Number.isInteger(n) && n >= 0 ? n : 1;
}

async function upsertPrice(tx: Tx, p: z.infer<typeof PriceObj>) {
  const data = {
    productId: p.product ?? null,
    plan: planOf(p),
    interval: p.recurring?.interval ?? "one_time",
    unitAmount: p.unit_amount ?? 0,
    currency: p.currency,
    lookupKey: p.lookup_key ?? null,
    version: versionOf(p.metadata?.version),
    active: p.active,
  };
  await tx.price.upsert({ where: { id: p.id }, create: { id: p.id, createdAt: d(p.created)!, ...data }, update: data });
}

const MRR_STATUSES = new Set(["active", "past_due"]);

type SubSummary = { id: string; plan: string; mrrCents: number };

async function customerSubs(tx: Tx, customerId: string): Promise<SubSummary[]> {
  return tx.subscription.findMany({
    where: { customerId, mrrCents: { gt: 0 } },
    select: { id: true, plan: true, mrrCents: true },
  });
}

const totalMrr = (subs: SubSummary[]) => subs.reduce((s, x) => s + x.mrrCents, 0);
const mainPlan = (subs: SubSummary[]) => (subs.length ? [...subs].sort((a, b) => b.mrrCents - a.mrrCents)[0].plan : null);

async function applySubscription(tx: Tx, event: Stripe.Event, s: z.infer<typeof SubscriptionObj>): Promise<Applied> {
  const at = d(event.created)!;
  await ensureCustomer(tx, s.customer, d(s.created)!);
  // Serialize everything that touches this customer's MRR: concurrent webhooks for the same
  // customer wait here, so "MRR before" is never read from a half-applied state.
  await tx.$executeRaw`SELECT 1 FROM customers WHERE id = ${s.customer} FOR UPDATE`;

  const existing = await tx.subscription.findUnique({ where: { id: s.id }, select: { lastEventAt: true } });
  if (existing && existing.lastEventAt > at) {
    return { status: "ignored", note: "Out-of-order delivery: a newer event for this subscription was already applied" };
  }

  const item = s.items.data[0];
  await upsertPrice(tx, item.price);
  const plan = planOf(item.price);
  const interval = item.price.recurring?.interval ?? "month";
  const quantity = item.quantity ?? 1;
  const status = event.type === "customer.subscription.deleted" ? "canceled" : s.status;
  const mrr = MRR_STATUSES.has(status)
    ? mrrCents(item.price.unit_amount ?? 0, interval, item.price.recurring?.interval_count ?? 1, quantity)
    : 0;

  const before = await customerSubs(tx, s.customer);

  const data = {
    customerId: s.customer,
    priceId: item.price.id,
    plan,
    interval,
    quantity,
    status,
    mrrCents: mrr,
    startedAt: d(s.start_date ?? s.created)!,
    currentPeriodStart: d(item.current_period_start ?? s.current_period_start),
    currentPeriodEnd: d(item.current_period_end ?? s.current_period_end),
    cancelAtPeriodEnd: s.cancel_at_period_end,
    canceledAt: d(s.canceled_at),
    endedAt: d(s.ended_at) ?? (status === "canceled" ? at : null),
    cancelReason: s.cancellation_details?.reason ?? null,
    cancelFeedback: s.cancellation_details?.feedback ?? null,
    lastEventAt: at,
  };
  await tx.subscription.upsert({ where: { id: s.id }, create: { id: s.id, ...data }, update: data });

  const after = await customerSubs(tx, s.customer);
  const mrrBefore = totalMrr(before);
  const mrrAfter = totalMrr(after);
  if (mrrBefore === mrrAfter) return { status: "processed" };

  let kind: MovementKind;
  if (mrrBefore === 0) {
    const hadMrr = await tx.mrrMovement.count({ where: { customerId: s.customer } });
    kind = hadMrr > 0 ? "reactivation" : "new";
  } else if (mrrAfter === 0) kind = "churn";
  else kind = mrrAfter > mrrBefore ? "expansion" : "contraction";

  await tx.mrrMovement.create({
    data: {
      customerId: s.customer,
      subscriptionId: s.id,
      eventId: event.id,
      occurredAt: at,
      month: monthStart(at),
      kind,
      deltaCents: mrrAfter - mrrBefore,
      mrrBeforeCents: mrrBefore,
      mrrAfterCents: mrrAfter,
      planBefore: mainPlan(before),
      planAfter: mainPlan(after),
    },
  });
  return { status: "processed", movement: kind };
}

async function upsertInvoice(tx: Tx, i: z.infer<typeof InvoiceObj>) {
  await ensureCustomer(tx, i.customer, d(i.created)!);
  let subscriptionId = i.subscription ?? i.parent?.subscription_details?.subscription ?? null;
  if (subscriptionId) {
    const known = await tx.subscription.findUnique({ where: { id: subscriptionId }, select: { id: true } });
    if (!known) subscriptionId = null; // invoice arrived before its subscription; keep the invoice, drop the link
  }
  const data = {
    customerId: i.customer,
    subscriptionId,
    status: i.status ?? "open",
    billingReason: i.billing_reason ?? null,
    amountDue: i.amount_due,
    amountPaid: i.amount_paid,
    currency: i.currency,
    periodStart: d(i.period_start),
    periodEnd: d(i.period_end),
    paidAt: d(i.status_transitions?.paid_at),
  };
  await tx.invoice.upsert({ where: { id: i.id }, create: { id: i.id, createdAt: d(i.created)!, ...data }, update: data });
}

async function upsertCreditNote(tx: Tx, c: z.infer<typeof CreditNoteObj>) {
  await ensureCustomer(tx, c.customer, d(c.created)!);
  let invoiceId = c.invoice ?? null;
  if (invoiceId) {
    const known = await tx.invoice.findUnique({ where: { id: invoiceId }, select: { id: true } });
    if (!known) invoiceId = null; // credit note arrived before its invoice; keep it, drop the link
  }
  const data = {
    customerId: c.customer,
    invoiceId,
    amount: c.amount,
    currency: c.currency,
    reason: c.reason ?? null,
    memo: c.memo ?? null,
    type: c.type ?? null,
    status: c.status,
  };
  await tx.creditNote.upsert({ where: { id: c.id }, create: { id: c.id, createdAt: d(c.created)!, ...data }, update: data });
}
