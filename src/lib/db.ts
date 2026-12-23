import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { PrismaClient } from "@/generated/prisma/client";
import { databaseUrl, readonlyDatabaseUrl } from "@/lib/secrets";

// One Prisma client (read-write, used by ingestion and the dashboard) and one plain pg pool that
// connects as the read-only role, used only by the SQL agent. Both are created lazily so that
// `next build` works without a database.

const g = globalThis as unknown as { __prisma?: PrismaClient; __roPool?: Pool };

function requireEnv(name: string, v: string | undefined): string {
  if (!v) throw new Error(`${name} is not set. Copy .env.example to .env.local and run npm run db:setup.`);
  return v;
}

// Sessions run in UTC. The Prisma pg adapter sends DateTime values without an offset, so in a
// session whose timezone is local (Postgres installers default to the OS zone) every stored
// timestamptz would be shifted by the UTC offset. Months are bucketed in UTC too.
const UTC = "-c timezone=UTC";

export function db(): PrismaClient {
  return (g.__prisma ??= new PrismaClient({
    adapter: new PrismaPg({ connectionString: requireEnv("DATABASE_URL", databaseUrl()), options: UTC }),
  }));
}

export const AGENT_LIMITS = { statementTimeoutMs: 5000, maxRows: 500 };

export function readonlyPool(): Pool {
  return (g.__roPool ??= new Pool({
    connectionString: requireEnv("READONLY_DATABASE_URL", readonlyDatabaseUrl()),
    max: 4,
    application_name: "pulse-agent",
    // Belt and braces: the role itself is read-only with a timeout (see scripts/db-setup.ts);
    // the session settings below apply the same limits even if the role were misconfigured.
    options: `${UTC} -c default_transaction_read_only=on -c statement_timeout=${AGENT_LIMITS.statementTimeoutMs}`,
  }));
}
