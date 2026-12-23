// Smoke tests for the two trust boundaries: the agent's SQL runner and the webhook endpoint.
//   npm run verify                     # SQL guards only
//   npm run verify -- --http http://localhost:3000   # also the webhook over HTTP
// Exits non-zero if any check fails.

import { config as loadEnv } from "dotenv";
loadEnv({ path: [".env.local", ".env"], quiet: true });

import Stripe from "stripe";
import { db, readonlyPool } from "../src/lib/db";
import { runSql } from "../src/lib/agent/sql";
import { stripeWebhookSecret } from "../src/lib/secrets";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};
const rejects = async (name: string, sql: string, expect: RegExp) => {
  try {
    await runSql(sql);
    check(name, false, "query ran");
  } catch (e) {
    const msg = (e as Error).message;
    check(name, expect.test(msg), msg.slice(0, 110));
  }
};

async function sqlGuards() {
  console.log("Agent SQL runner (read-only role)");
  const ok = await runSql("SELECT count(*) AS n FROM mrr_movements");
  check("plain SELECT works", ok.rowCount === 1);
  await rejects("INSERT is refused before it reaches Postgres", "INSERT INTO prices (id) VALUES ('x')", /Only a single SELECT/);
  await rejects("two statements are refused", "SELECT 1; DROP TABLE customers", /Only one statement/);
  await rejects("a DELETE hidden in a CTE is refused", "WITH d AS (DELETE FROM invoices RETURNING id) SELECT count(*) FROM d", /data-modifying|read-only|permission denied/);
  await rejects("customer emails are not readable", "SELECT email FROM customers LIMIT 1", /permission denied/);
  await rejects("raw webhook payloads are not readable", "SELECT payload FROM stripe_events LIMIT 1", /permission denied/);
  await rejects("long queries hit the statement timeout", "SELECT pg_sleep(8)", /timeout/);
  const big = await runSql("SELECT g FROM generate_series(1, 5000) g");
  check("results are capped", big.truncated && big.rowCount === 500, `${big.rowCount} rows, truncated=${big.truncated}`);
  // Directly on the pool, bypassing the runner's own guards: the role alone must still refuse writes.
  const direct = await readonlyPool()
    .query("UPDATE subscriptions SET mrr_cents = 0")
    .then(() => "ran")
    .catch((e: Error) => e.message);
  check("the role itself refuses writes (no runner guards)", direct !== "ran", direct);
}

async function webhook(base: string) {
  console.log(`\nWebhook endpoint at ${base}`);
  const secret = stripeWebhookSecret()!;
  const url = new URL("/api/webhooks/stripe", base);
  const now = Math.floor(Date.now() / 1000);
  const event = {
    id: `evt_verify_${now}`,
    object: "event",
    api_version: "2026-12-16.endive",
    created: now,
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type: "customer.created",
    data: { object: { id: `cus_verify_${now}`, object: "customer", created: now, name: "Verify Check Co", metadata: { fictional: "true" } } },
  };
  const payload = JSON.stringify(event);
  const post = (body: string, sig?: string) =>
    fetch(url, { method: "POST", headers: { "content-type": "application/json", ...(sig ? { "stripe-signature": sig } : {}) }, body }).then(async (r) => ({
      status: r.status,
      body: (await r.json()) as Record<string, unknown>,
    }));
  const sig = Stripe.webhooks.generateTestHeaderString({ payload, secret });
  const first = await post(payload, sig);
  check("signed event is processed", first.status === 200 && first.body.duplicate === false, JSON.stringify(first.body));
  const again = await post(payload, sig);
  check("same event again is a no-op duplicate", again.status === 200 && again.body.duplicate === true, JSON.stringify(again.body));
  const bad = await post(payload.replace("Verify Check Co", "Tampered Co"), sig);
  check("tampered body is rejected", bad.status === 400, String(bad.body.error).slice(0, 80));
  const wrong = await post(payload, Stripe.webhooks.generateTestHeaderString({ payload, secret: "whsec_wrong" }));
  check("wrong secret is rejected", wrong.status === 400);
  const none = await post(payload);
  check("missing signature is rejected", none.status === 400);

  // Leave the demo data as the seed made it.
  await db().$transaction([
    db().stripeEvent.deleteMany({ where: { id: { startsWith: "evt_verify_" } } }),
    db().customer.deleteMany({ where: { id: { startsWith: "cus_verify_" } } }),
  ]);
  await db().$disconnect();
}

async function main() {
  await sqlGuards();
  const i = process.argv.indexOf("--http");
  if (i > 0) await webhook(process.argv[i + 1]);
  await readonlyPool().end();
  console.log(failed ? `\n${failed} check(s) failed` : "\nAll checks passed");
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
