import Stripe from "stripe";
import { z } from "zod";
import { db } from "@/lib/db";
import { handleStripeWebhook } from "@/lib/ingest";
import { stripeWebhookSecret } from "@/lib/secrets";

// Demo endpoint for the Webhooks page. It re-delivers an event Pulse already stored, through the
// real verification + ingestion path, either correctly signed (should come back "duplicate") or with
// a tampered body (should be rejected by signature verification). It can only replay stored events,
// and ingestion is idempotent, so it cannot change any data.
const Body = z.object({ id: z.string().startsWith("evt_"), mode: z.enum(["replay", "tamper"]) });

export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Expected { id, mode }" }, { status: 400 });
  const secret = stripeWebhookSecret();
  if (!secret) return Response.json({ error: "STRIPE_WEBHOOK_SECRET is not configured" }, { status: 500 });

  const stored = await db().stripeEvent.findUnique({ where: { id: parsed.data.id }, select: { payload: true } });
  if (!stored) return Response.json({ error: "Unknown event" }, { status: 404 });

  const payload = JSON.stringify(stored.payload);
  const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret });
  // Tamper: sign the original bytes, then send a body with one number changed (or one extra byte).
  let sent = payload;
  if (parsed.data.mode === "tamper") {
    const changed = payload.replace(/"(amount_paid|unit_amount|quantity)":(\d+)/, (_, k, v) => `"${k}":${Number(v) + 1}`);
    sent = changed !== payload ? changed : `${payload} `;
  }
  const t0 = Date.now();
  const res = await handleStripeWebhook(sent, signature);
  return Response.json({ status: res.status, body: res.body, ms: Date.now() - t0 });
}
