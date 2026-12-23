import { handleStripeWebhook } from "@/lib/ingest";

// Stripe webhook endpoint. Point `stripe listen --forward-to localhost:3000/api/webhooks/stripe`
// (or a Stripe test-mode webhook) here. The body must be read as raw text: signature
// verification is over the exact bytes Stripe sent.
export async function POST(req: Request) {
  const raw = await req.text();
  const { status, body } = await handleStripeWebhook(raw, req.headers.get("stripe-signature"));
  return Response.json(body, { status });
}
