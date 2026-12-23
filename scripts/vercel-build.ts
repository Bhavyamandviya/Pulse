// Build step for Vercel (run by `npm run vercel-build`, which Vercel uses instead of `build`).
//
// With only the database connection configured (the Neon integration sets DATABASE_URL and
// DATABASE_URL_UNPOOLED), this prepares the database before `next build`:
//   1. apply migrations and create the agent's read-only role (scripts/db-setup.ts, safe to re-run);
//   2. load the fictional Quillstack demo data, but only if no events are stored yet.
// The read-only password and webhook secret are derived from the database password (src/lib/secrets.ts).

import { config as loadEnv } from "dotenv";
loadEnv({ path: [".env.local", ".env"], quiet: true });

import { spawnSync } from "node:child_process";
import { Client } from "pg";
import { databaseUrl } from "../src/lib/secrets";

function run(cmd: string) {
  console.log(`\n> ${cmd}`);
  const r = spawnSync(cmd, { stdio: "inherit", shell: true });
  if (r.status !== 0) throw new Error(`${cmd} failed`);
}

async function main() {
  const url = databaseUrl();
  if (!url) {
    console.log("No DATABASE_URL: skipping database setup.");
    return;
  }
  run("npx tsx scripts/db-setup.ts");

  const c = new Client({ connectionString: url });
  await c.connect();
  const { rows } = await c.query<{ n: number }>("SELECT count(*)::int AS n FROM stripe_events");
  await c.end();
  if (rows[0].n > 0) {
    console.log(`\n${rows[0].n.toLocaleString("en-US")} events already stored: skipping the demo seed.`);
    return;
  }
  run("npx tsx scripts/seed.ts --concurrency 12");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
