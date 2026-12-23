// Stripe API client for the optional real test-mode path (scripts/stripe-setup.ts).
// Webhook verification does not need any of this: it only uses STRIPE_WEBHOOK_SECRET.

import Stripe from "stripe";
import { stripeWebhookSecret } from "@/lib/secrets";

export type StripeMode = "test" | "live" | "unknown";

const modeOf = (key: string | undefined): StripeMode | null =>
  !key ? null : /^(sk|rk|pk)_test_/.test(key) ? "test" : /^(sk|rk|pk)_live_/.test(key) ? "live" : "unknown";

/** Which keys are configured, and in which mode. Never returns the keys themselves. */
export function stripeKeyStatus() {
  return {
    secret: modeOf(process.env.STRIPE_SECRET_KEY),
    publishable: modeOf(process.env.STRIPE_PUBLISH_KEY),
    webhookSecret: Boolean(stripeWebhookSecret()),
  };
}

let client: Stripe | null = null;

/** Server-side Stripe client. Pulse is a demo on fictional data, so live keys are refused. */
export function stripe(): Stripe {
  if (client) return client;
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("STRIPE_SECRET_KEY is not set. Add your test-mode secret key (sk_test_...) to .env.local.");
  if (modeOf(key) !== "test") {
    throw new Error("STRIPE_SECRET_KEY must be a test-mode key (sk_test_... or rk_test_...). Pulse never talks to live Stripe.");
  }
  client = new Stripe(key, { appInfo: { name: "pulse-demo" } });
  return client;
}

/** The webhook events Pulse applies. Anything else is stored and marked ignored. */
export const PULSE_EVENTS = [
  "customer.created",
  "customer.updated",
  "price.created",
  "price.updated",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.paid",
  "invoice.payment_failed",
  "invoice.finalized",
] as const;
