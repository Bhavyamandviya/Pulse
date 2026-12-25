// Build step for Vercel (run by `npm run vercel-build`, which Vercel uses instead of `build`).
//
// With only the database connection configured (the Neon integration sets DATABASE_URL and
// DATABASE_URL_UNPOOLED), this prepares the database before `next build`:
//   1. apply migrations and create the agent's read-only role (scripts/db-setup.ts, safe to re-run);
//   2. load the fictional Quillstack demo data: only the events not stored yet (all of them on an
//      empty database, the expansion set on one seeded before it existed, nothing after that).
//   3. add the days that have passed since the seed ends (scripts/advance.ts; a daily cron does the same).
// The read-only password and webhook secret are derived from the database password (src/lib/secrets.ts).

import { config as loadEnv } from "dotenv";
loadEnv({ path: [".env.local", ".env"], quiet: true });

import { spawnSync } from "node:child_process";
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
  run("npx tsx scripts/seed.ts --missing-only --concurrency 12");
  run("npx tsx scripts/advance.ts");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
