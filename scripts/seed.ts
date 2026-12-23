// Seed Pulse with synthetic Stripe events for a fictional SaaS: the base set (2025-2026,
// src/lib/seed/generate.ts) plus the expansion set (founding beta from mid-2024, Enterprise,
// dunning, refunds; src/lib/seed/expand.ts). Both are deterministic, so the same ids every time.
//
// Every event is signed with STRIPE_WEBHOOK_SECRET and goes through the same verification and
// ingestion code as a real Stripe delivery: in-process by default (fast), or over HTTP to a
// running server with --http.
//
//   npm run db:seed                       # ingest both sets in-process
//   npm run db:seed -- --dataset base     # only one set: base, expansion or all (default)
//   npm run db:seed -- --missing-only     # skip events already stored (cheap re-runs, used by the Vercel build)
//   npm run db:seed -- --reset            # wipe billing tables first
//   npm run db:seed -- --http http://localhost:3000
//   npm run db:seed -- --dry-run          # generate only, print stats
//
// Running it twice without --reset is a free idempotency test: every event comes back "duplicate".

import { config as loadEnv } from "dotenv";
loadEnv({ path: [".env.local", ".env"], quiet: true });

import Stripe from "stripe";
import { generate, type Generated, type SeedEvent } from "../src/lib/seed/generate";
import { generateExpansion } from "../src/lib/seed/expand";
import { stripeWebhookSecret } from "../src/lib/secrets";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

async function main() {
  const t0 = Date.now();
  const dataset = opt("dataset") ?? "all";
  if (!["all", "base", "expansion"].includes(dataset)) throw new Error(`--dataset must be all, base or expansion (got ${dataset})`);
  const sets: Generated[] = [];
  if (dataset !== "expansion") sets.push(generate());
  if (dataset !== "base") sets.push(generateExpansion());
  let events = sets.flatMap((g) => g.events);
  const partitionOf = new Map(sets.flatMap((g) => [...g.partitionOf]));
  const customers = sets.reduce((n, g) => n + g.customers, 0);
  const byType = new Map<string, number>();
  for (const e of events) byType.set(e.type, (byType.get(e.type) ?? 0) + 1);
  console.log(`Generated ${events.length.toLocaleString("en-US")} events for ${customers.toLocaleString("en-US")} fictional customers in ${Date.now() - t0} ms`);
  for (const [type, n] of [...byType].sort((a, b) => b[1] - a[1])) console.log(`  ${type.padEnd(34)} ${n.toLocaleString("en-US")}`);
  if (flag("dry-run")) return dryRunStats(events);

  const secret = stripeWebhookSecret();
  if (!secret) throw new Error("STRIPE_WEBHOOK_SECRET is not set (see .env.example)");
  const httpBase = opt("http");
  const concurrency = Number(opt("concurrency") ?? (httpBase ? 6 : 8));

  // Imported lazily so --dry-run works without a database.
  const { handleStripeWebhook } = await import("../src/lib/ingest");
  const { db } = await import("../src/lib/db");

  if (flag("reset")) {
    await db().$executeRawUnsafe(
      "TRUNCATE credit_notes, mrr_movements, invoices, subscriptions, prices, customers, stripe_events RESTART IDENTITY CASCADE",
    );
    console.log("Reset billing tables.");
  }

  if (flag("missing-only")) {
    const stored = new Set<string>();
    const all = events.map((e) => e.id);
    for (let i = 0; i < all.length; i += 5000) {
      const rows = await db().$queryRaw<{ id: string }[]>`SELECT id FROM stripe_events WHERE id = ANY(${all.slice(i, i + 5000)})`;
      for (const r of rows) stored.add(r.id);
    }
    events = events.filter((e) => !stored.has(e.id));
    console.log(`${stored.size.toLocaleString("en-US")} events already stored; ${events.length.toLocaleString("en-US")} to ingest.`);
    if (!events.length) return db().$disconnect();
  }

  const counts = { processed: 0, ignored: 0, duplicate: 0, failed: 0, skipped: 0 };
  const deliver = async (e: SeedEvent) => {
    const payload = JSON.stringify(e);
    const header = Stripe.webhooks.generateTestHeaderString({ payload, secret });
    let status: number;
    let body: Record<string, unknown>;
    if (httpBase) {
      const res = await fetch(new URL("/api/webhooks/stripe", httpBase), {
        method: "POST",
        headers: { "content-type": "application/json", "stripe-signature": header },
        body: payload,
      });
      status = res.status;
      body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    } else {
      ({ status, body } = await handleStripeWebhook(payload, header));
    }
    if (status !== 200) {
      counts.failed++;
      if (counts.failed <= 5) console.error(`  ${e.id} ${e.type}: HTTP ${status}`, body);
      return false;
    }
    if (body.duplicate) counts.duplicate++;
    else if (body.status === "ignored") counts.ignored++;
    else counts.processed++;
    return true;
  };

  // Per-customer order matters (MRR is derived from state transitions); different customers are
  // independent. So: prices first, then customers' event streams spread over N workers.
  const partitions = new Map<string, SeedEvent[]>();
  for (const e of events) {
    const p = partitionOf.get(e.id)!;
    if (!partitions.has(p)) partitions.set(p, []);
    partitions.get(p)!.push(e);
  }
  // Price events of both sets, in time order, before any customer stream.
  for (const e of (partitions.get("_prices") ?? []).sort((a, b) => a.created - b.created)) {
    if (!(await deliver(e))) throw new Error(`Price event ${e.id} failed; not ingesting customers without their prices.`);
  }
  partitions.delete("_prices");

  const queue = [...partitions.values()];
  let done = 0;
  const total = events.length;
  const t1 = Date.now();
  const tick = setInterval(() => {
    const n = counts.processed + counts.ignored + counts.duplicate + counts.failed;
    const rate = n / ((Date.now() - t1) / 1000);
    process.stdout.write(`\r  ${n.toLocaleString("en-US")} / ${total.toLocaleString("en-US")} events  (${Math.round(rate)}/s)   `);
  }, 500);
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      for (let stream = queue.shift(); stream; stream = queue.shift()) {
        // A failed event ends its customer's stream: delivering later events past a gap would apply
        // them out of order. Re-running with --missing-only resumes the stream where it stopped.
        for (let i = 0; i < stream.length; i++) {
          if (!(await deliver(stream[i]))) {
            counts.skipped += stream.length - i - 1;
            break;
          }
        }
        done++;
      }
    }),
  );
  clearInterval(tick);
  console.log(
    `\nIngested in ${((Date.now() - t1) / 1000).toFixed(1)} s: ${counts.processed} processed, ${counts.ignored} ignored, ${counts.duplicate} duplicate, ${counts.failed} failed${counts.skipped ? ` (${counts.skipped} later events of those customers held back; re-run with --missing-only)` : ""} (${done} customer streams).`,
  );

  const rows = await db().$queryRaw<{ month: Date; end_mrr: number; churned: number; customers: number }[]>`
    SELECT month, (end_mrr_cents / 100)::int AS end_mrr, churned_customers AS churned, end_customers AS customers
    FROM monthly_mrr ORDER BY month`;
  console.log("\nMonth      End MRR    Customers  Churned");
  for (const r of rows) {
    console.log(
      `${r.month.toISOString().slice(0, 7)}   $${r.end_mrr.toLocaleString("en-US").padStart(8)}  ${String(r.customers).padStart(9)}  ${String(r.churned).padStart(7)}`,
    );
  }
  await db().$disconnect();
  if (counts.failed) process.exitCode = 1;
}

/** Rough churn-by-month from the raw events, to sanity-check the planted story without a DB. */
function dryRunStats(events: SeedEvent[]) {
  const churn = new Map<string, number>();
  const signups = new Map<string, number>();
  for (const e of events) {
    const m = new Date(e.created * 1000).toISOString().slice(0, 7);
    if (e.type === "customer.subscription.deleted") churn.set(m, (churn.get(m) ?? 0) + 1);
    if (e.type === "customer.created") signups.set(m, (signups.get(m) ?? 0) + 1);
  }
  console.log("\nMonth    Signups  Canceled subs");
  for (const m of [...signups.keys()].sort()) console.log(`${m}  ${String(signups.get(m)).padStart(7)}  ${String(churn.get(m) ?? 0).padStart(13)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
