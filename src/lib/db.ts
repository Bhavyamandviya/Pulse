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

// Hosted Postgres closes idle connections (Neon suspends its compute), and a frozen serverless
// instance may not notice. Never wait forever on a connection that is gone.
const CONNECT_TIMEOUT_MS = 10_000;

const logDropped = (pool: string) => (err: Error) => console.warn(`[db] ${pool} connection dropped: ${err.message}`);

export function db(): PrismaClient {
  return (g.__prisma ??= new PrismaClient({
    adapter: new PrismaPg(
      {
        connectionString: requireEnv("DATABASE_URL", databaseUrl()),
        options: UTC,
        keepAlive: true,
        connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
        query_timeout: 20_000,
      },
      { onPoolError: logDropped("app"), onConnectionError: logDropped("app") },
    ),
  }));
}

export const AGENT_LIMITS = { statementTimeoutMs: 5000, maxRows: 500 };

export function readonlyPool(): Pool {
  if (g.__roPool) return g.__roPool;
  const pool = new Pool({
    connectionString: requireEnv("READONLY_DATABASE_URL", readonlyDatabaseUrl()),
    max: 2, // per server instance; the role allows 8 in total (scripts/db-setup.ts)
    keepAlive: true,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    // Longer than the server-side statement timeout, so it only fires when the server is unreachable.
    query_timeout: AGENT_LIMITS.statementTimeoutMs + 3000,
    application_name: "pulse-agent",
    // Belt and braces: the role itself is read-only with a timeout (see scripts/db-setup.ts);
    // the session settings below apply the same limits even if the role were misconfigured.
    // idle_session_timeout: a frozen serverless instance can't run the pool's own idle timer, so it
    // would keep its connections and use up the role's limit. Postgres closes them instead.
    options: `${UTC} -c idle_session_timeout=5000 -c default_transaction_read_only=on -c statement_timeout=${AGENT_LIMITS.statementTimeoutMs}`,
  });
  // Without a listener, a dropped idle connection is an uncaught exception that ends the process.
  // The pool has already discarded the client; the next query opens a new one.
  pool.on("error", logDropped("read-only"));
  return (g.__roPool = pool);
}
