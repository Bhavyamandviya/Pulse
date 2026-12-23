// One-time database setup for local development:
//   1. create the database named in DATABASE_URL if it does not exist,
//   2. apply Prisma migrations (tables, metric views, column comments),
//   3. create the read-only role the SQL agent connects as (READONLY_DATABASE_URL).
//
// Safe to re-run.

import { config as loadEnv } from "dotenv";
loadEnv({ path: [".env.local", ".env"], quiet: true });

import { spawnSync } from "node:child_process";
import { Client } from "pg";
import { databaseUrl, readonlyDatabaseUrl } from "../src/lib/secrets";

function need(name: string, v: string | undefined): URL {
  if (!v) throw new Error(`${name} is not set. Copy .env.example to .env.local and fill it in.`);
  return new URL(v);
}

async function main() {
  const app = need("DATABASE_URL", databaseUrl());
  const ro = need("READONLY_DATABASE_URL", readonlyDatabaseUrl());
  const dbName = decodeURIComponent(app.pathname.slice(1));
  const roUser = decodeURIComponent(ro.username);
  const roPassword = decodeURIComponent(ro.password);
  if (!dbName || !roUser || !roPassword) throw new Error("DATABASE_URL needs a database name; READONLY_DATABASE_URL needs a user and password.");

  // 1. Database (hosted Postgres such as Neon creates it for you; skip if the admin db isn't reachable)
  try {
    const adminUrl = new URL(app);
    adminUrl.pathname = "/postgres";
    const admin = new Client({ connectionString: adminUrl.toString() });
    await admin.connect();
    const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
    if (exists.rowCount === 0) {
      const { rows } = await admin.query("SELECT format('CREATE DATABASE %I', $1::text) AS sql", [dbName]);
      await admin.query(rows[0].sql);
      console.log(`Created database ${dbName}.`);
    } else console.log(`Database ${dbName} exists.`);
    await admin.end();
  } catch (err) {
    console.log(`Skipped creating the database (${(err as Error).message}); assuming ${dbName} exists.`);
  }

  // 2. Migrations
  const migrate = spawnSync("npx prisma migrate deploy", { stdio: "inherit", shell: true });
  if (migrate.status !== 0) throw new Error("prisma migrate deploy failed");

  // 3. Read-only role for the agent
  const c = new Client({ connectionString: app.toString() });
  await c.connect();
  const fmt = async (template: string, ...args: string[]) => {
    const placeholders = args.map((_, i) => `$${i + 1}::text`).join(", ");
    const { rows } = await c.query(`SELECT format('${template}', ${placeholders}) AS sql`, args);
    await c.query(rows[0].sql);
  };
  // Every client (the app, the agent, psql) sees and buckets times in UTC.
  await fmt("ALTER DATABASE %I SET timezone = %L", dbName, "UTC");

  const role = await c.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [roUser]);
  if (role.rowCount === 0) await fmt("CREATE ROLE %I LOGIN PASSWORD %L", roUser, roPassword);
  else await fmt("ALTER ROLE %I LOGIN PASSWORD %L", roUser, roPassword);

  // Read-only by default, short statements, no idle transactions, few connections.
  // No NOSUPERUSER here: hosted Postgres (Neon, Supabase) doesn't let the owner touch the superuser
  // attribute at all, and a new role is never a superuser. Check it instead of setting it.
  await fmt("ALTER ROLE %I NOCREATEDB NOCREATEROLE CONNECTION LIMIT 8", roUser);
  const su = await c.query("SELECT rolsuper FROM pg_roles WHERE rolname = $1", [roUser]);
  if (su.rows[0]?.rolsuper) throw new Error(`${roUser} is a superuser: run ALTER ROLE ${roUser} NOSUPERUSER as a superuser.`);
  await fmt("ALTER ROLE %I SET default_transaction_read_only = on", roUser);
  await fmt("ALTER ROLE %I SET statement_timeout = %L", roUser, "5s");
  await fmt("ALTER ROLE %I SET idle_in_transaction_session_timeout = %L", roUser, "10s");

  await fmt("GRANT CONNECT ON DATABASE %I TO %I", dbName, roUser);
  await fmt("REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I", roUser);
  await fmt("GRANT USAGE ON SCHEMA public TO %I", roUser);
  await fmt("GRANT SELECT ON prices, subscriptions, invoices, credit_notes, mrr_movements, monthly_mrr, customer_mrr_monthly TO %I", roUser);
  // Column-level grants: the agent never sees customer emails or raw webhook payloads.
  await fmt("GRANT SELECT (id, name, company, country, acquisition_channel, created_at, updated_at) ON customers TO %I", roUser);
  await fmt(
    "GRANT SELECT (id, type, api_version, livemode, created_at, received_at, processed_at, status, note) ON stripe_events TO %I",
    roUser,
  );
  await c.end();
  console.log(`Read-only role ${roUser} is ready (SELECT only, read-only transactions, 5 s statement timeout).`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
