import { createHmac } from "node:crypto";

// Connection strings and secrets, with deploy-friendly fallbacks.
//
// Locally everything comes from .env.local. On a host where only the database connection is
// configured (e.g. Vercel with the Neon integration, which sets DATABASE_URL and
// DATABASE_URL_UNPOOLED), the read-only role's password and the webhook signing secret are derived
// from the database owner's password with HMAC-SHA256. Nobody has to invent, copy or paste them,
// and they are exactly as secret as the database password itself. Setting READONLY_DATABASE_URL or
// STRIPE_WEBHOOK_SECRET explicitly always wins (do that for a real Stripe endpoint, whose signing
// secret Stripe issues).

const env = (name: string) => process.env[name] || undefined; // treat "" as unset

/** The read-write connection. Prefers a direct (unpooled) connection when the host provides one. */
export function databaseUrl(): string | undefined {
  return env("DATABASE_URL_UNPOOLED") ?? env("DATABASE_URL");
}

function derive(label: string): string | undefined {
  const url = databaseUrl();
  if (!url) return undefined;
  const ownerPassword = decodeURIComponent(new URL(url).password);
  if (!ownerPassword) return undefined;
  return createHmac("sha256", ownerPassword).update(`pulse:${label}`).digest("hex");
}

export const READONLY_ROLE = "pulse_readonly";

/** Connection for the SQL agent's read-only role. */
export function readonlyDatabaseUrl(): string | undefined {
  const explicit = env("READONLY_DATABASE_URL");
  if (explicit) return explicit;
  const base = databaseUrl();
  const password = derive("readonly-role");
  if (!base || !password) return undefined;
  const url = new URL(base);
  url.username = READONLY_ROLE;
  url.password = password.slice(0, 40); // 160 bits; Neon requires at least 60 for SQL-created roles
  return url.toString();
}

/** Secret used to verify (and, for the demo seed and replays, sign) Stripe webhooks. */
export function stripeWebhookSecret(): string | undefined {
  const explicit = env("STRIPE_WEBHOOK_SECRET");
  if (explicit) return explicit;
  const d = derive("stripe-webhook");
  return d ? `whsec_${d}` : undefined;
}
