// Connect Pulse to a real Stripe account in TEST MODE. Live keys are refused.
//
//   npm run stripe:setup -- --check          # check the keys; read-only, creates nothing
//   npm run stripe:setup                     # create Pulse's plans (3 products, 6 prices); safe to re-run
//   npm run stripe:setup -- --demo 5         # also create 5 test customers with subscriptions,
//                                            #   then upgrade one and cancel one (card pm_card_visa)
//   npm run stripe:setup -- --backfill       # pull the account's recent events (last 30 days) from the
//                                            #   API and ingest them, for when no webhook was listening
//   npm run stripe:setup -- --endpoint https://your-app.example/api/webhooks/stripe
//                                            # register a webhook endpoint for a deployed app and
//                                            #   print its signing secret
//
// Locally, webhooks come from the Stripe CLI instead:
//   stripe listen --forward-to localhost:3000/api/webhooks/stripe

import { config as loadEnv } from "dotenv";
loadEnv({ path: [".env.local", ".env"], quiet: true });

import Stripe from "stripe";
import { PULSE_EVENTS, stripe, stripeKeyStatus } from "../src/lib/stripe";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

// Same plans and list prices as the seed (src/lib/seed/generate.ts), version 1.
const PLANS = [
  { plan: "starter", name: "Starter", month: 1900, year: 19000 },
  { plan: "growth", name: "Growth", month: 4900, year: 49000 },
  { plan: "scale", name: "Scale", month: 14900, year: 149000 },
] as const;
const lookupKey = (plan: string, interval: string) => `${plan}_${interval}_v1`;

async function check() {
  const keys = stripeKeyStatus();
  console.log(`Secret key:       ${keys.secret ?? "missing"}`);
  console.log(`Publishable key:  ${keys.publishable ?? "missing"} (not used by Pulse's server code)`);
  console.log(`Webhook secret:   ${keys.webhookSecret ? "set" : "missing"}`);
  if (keys.publishable && keys.secret && keys.publishable !== keys.secret) {
    throw new Error("The publishable and secret keys are from different modes (test vs live).");
  }
  const account = await stripe().accounts.retrieveCurrent();
  const name = account.settings?.dashboard?.display_name ?? account.business_profile?.name ?? "(no name)";
  console.log(`Stripe account:   ${account.id} · ${name} · test mode\n`);
}

async function ensureCatalog() {
  const s = stripe();
  const products: Record<string, string> = {};
  for (const p of PLANS) {
    const id = `pulse_${p.plan}`;
    const existing = await s.products.retrieve(id).catch((e: Stripe.errors.StripeError) => {
      if (e.code === "resource_missing") return null;
      throw e;
    });
    const product =
      existing ??
      (await s.products.create({ id, name: `Pulse ${p.name}`, metadata: { plan: p.plan, pulse: "true" } }));
    products[p.plan] = product.id;
    console.log(`${existing ? "exists " : "created"}  product ${product.id}`);
  }

  const keys = PLANS.flatMap((p) => [lookupKey(p.plan, "month"), lookupKey(p.plan, "year")]);
  const found = await s.prices.list({ lookup_keys: keys, limit: 10 });
  const prices = new Map(found.data.map((x) => [x.lookup_key!, x]));
  for (const p of PLANS) {
    for (const interval of ["month", "year"] as const) {
      const key = lookupKey(p.plan, interval);
      if (prices.has(key)) {
        console.log(`exists   price ${prices.get(key)!.id}  ${key}`);
        continue;
      }
      const price = await s.prices.create({
        product: products[p.plan],
        currency: "usd",
        unit_amount: p[interval],
        recurring: { interval },
        lookup_key: key,
        nickname: `${p.name} ${interval}ly`,
        metadata: { plan: p.plan, version: "1" },
      });
      prices.set(key, price);
      console.log(`created  price ${price.id}  ${key}`);
    }
  }
  return prices;
}

async function demo(n: number, prices: Map<string, Stripe.Price>) {
  const s = stripe();
  const channels = ["organic", "paid_search", "referral", "partner", "outbound"];
  const choices = [...prices.values()].filter((p) => p.recurring?.interval === "month");
  const subs: Stripe.Subscription[] = [];
  const stamp = Date.now().toString(36);
  for (let i = 0; i < n; i++) {
    const customer = await s.customers.create({
      name: `Pulse Test Co ${stamp}-${i + 1}`,
      email: `pulse-test-${stamp}-${i + 1}@example.com`,
      metadata: { fictional: "true", company: `Pulse Test Co ${stamp}-${i + 1}`, acquisition_channel: channels[i % channels.length] },
    });
    // Stripe's published test card; works only in test mode.
    const pm = await s.paymentMethods.attach("pm_card_visa", { customer: customer.id });
    await s.customers.update(customer.id, { invoice_settings: { default_payment_method: pm.id } });
    const price = choices[i % choices.length];
    const sub = await s.subscriptions.create({
      customer: customer.id,
      items: [{ price: price.id, quantity: 1 + (i % 3) }],
      payment_behavior: "error_if_incomplete",
    });
    subs.push(sub);
    console.log(`created  ${customer.id}  ${price.lookup_key} × ${1 + (i % 3)}  (${sub.status})`);
  }
  const upgrade = subs.find((x) => x.items.data[0].price.lookup_key === "starter_month_v1");
  const growth = prices.get("growth_month_v1");
  if (upgrade && growth) {
    await s.subscriptions.update(upgrade.id, {
      items: [{ id: upgrade.items.data[0].id, price: growth.id }],
      proration_behavior: "none",
    });
    console.log(`upgraded ${upgrade.id}  starter → growth   (expect an "expansion" movement)`);
  }
  const cancel = subs.find((x) => x.id !== upgrade?.id);
  if (cancel) {
    await s.subscriptions.cancel(cancel.id, { cancellation_details: { feedback: "too_expensive" } });
    console.log(`canceled ${cancel.id}  feedback too_expensive (expect a "churn" movement)`);
  }
}

async function backfill() {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) throw new Error("STRIPE_WEBHOOK_SECRET is not set.");
  // Imported here so --check and --endpoint work without a database.
  const { handleStripeWebhook } = await import("../src/lib/ingest");
  const events: Stripe.Event[] = [];
  for await (const e of stripe().events.list({ types: [...PULSE_EVENTS], limit: 100 })) events.push(e);
  events.sort((a, b) => a.created - b.created);
  const tally: Record<string, number> = {};
  for (const e of events) {
    // Sign it like a delivery and send it through the webhook handler, so it gets the same
    // verification, idempotency and ordering rules as a real webhook.
    const payload = JSON.stringify(e);
    const res = await handleStripeWebhook(payload, Stripe.webhooks.generateTestHeaderString({ payload, secret }));
    const body = res.body as { duplicate?: boolean; status?: string; error?: string };
    const k = res.status !== 200 ? `error ${res.status}` : body.duplicate ? "duplicate" : (body.status ?? "ok");
    tally[k] = (tally[k] ?? 0) + 1;
    if (res.status !== 200) console.log(`  ${e.id} ${e.type}: ${body.error}`);
  }
  console.log(`Backfilled ${events.length} events from the last 30 days:`, tally);
  const { db } = await import("../src/lib/db");
  await db().$disconnect();
}

async function endpoint(url: string) {
  const u = new URL(url);
  if (u.protocol !== "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) {
    throw new Error("Stripe can only deliver to a public https URL. For local development use `stripe listen` instead.");
  }
  const existing = await stripe().webhookEndpoints.list({ limit: 100 });
  const same = existing.data.find((w) => w.url === url);
  if (same) {
    console.log(`Endpoint ${same.id} already exists for ${url}. Its signing secret is shown in the Stripe Dashboard (Developers → Webhooks).`);
    return;
  }
  const w = await stripe().webhookEndpoints.create({ url, enabled_events: [...PULSE_EVENTS], description: "Pulse revenue analytics" });
  console.log(`Created webhook endpoint ${w.id} → ${url}`);
  console.log(`\nSigning secret (shown once; set it as STRIPE_WEBHOOK_SECRET where the app is deployed):\n  ${w.secret}`);
}

async function main() {
  await check();
  if (flag("check")) return;
  const url = opt("endpoint");
  if (url) return endpoint(url);
  if (flag("backfill")) return backfill();
  const prices = await ensureCatalog();
  const n = opt("demo");
  if (n) {
    console.log("");
    await demo(Math.min(Math.max(Number(n) || 5, 2), 20), prices);
    console.log("\nIf `stripe listen` was forwarding to Pulse, these events are already on the Webhooks page.");
    console.log("If not, run: npm run stripe:setup -- --backfill");
  }
}

main().catch((e) => {
  console.error(`\n${(e as Error).message}`);
  process.exitCode = 1;
});
