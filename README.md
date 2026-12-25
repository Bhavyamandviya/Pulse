# Pulse

**Stripe billing events in, revenue answers out.** Pulse ingests Stripe-style webhooks into Postgres, derives MRR movements as each event lands, and shows MRR, churn and cohorts on a dashboard. An agent answers questions like *"why did churn spike in March?"* by running read-only SQL against the same data, and every query it runs is shown with its result and a chart.

> All data is fictional. Pulse ships with a seed generator for **Quillstack**, a made-up team-docs SaaS: about 2,000 customers and 26,000 Stripe-shaped events over two years. No real company, customer or Stripe account is involved.

![Dashboard: MRR, KPIs and churn by plan](docs/dashboard.jpg)

| | |
|---|---|
| ![MRR movements, the March bridge and the cohort heatmap](docs/movements-cohorts.jpg) | ![The agent answering "Why did churn spike in March 2026?"](docs/ask-march-churn.jpg) |
| MRR movements by month, a start-to-end bridge for any month, and logo/revenue retention by signup cohort. | The agent lists tables, reads the schema, then runs five queries. Each step shows its SQL, result table and chart. |

![Webhook page: a tampered re-delivery is rejected with HTTP 400](docs/webhooks.jpg)

## What it does

- **Webhook ingestion.** `POST /api/webhooks/stripe` verifies the `Stripe-Signature` header with the Stripe SDK, stores the raw event under its id, and applies it in one transaction. Re-deliveries are no-ops, failures roll back so Stripe's retry gets a clean slate, and the Webhooks page lets you re-deliver a stored event, signed or with a tampered body.
- **Metrics.** Customers, prices, subscriptions and invoices are kept current. Each change in a customer's MRR is written as a movement: *new*, *expansion*, *contraction*, *churn* or *reactivation*. Two SQL views on top of those movements feed every number on the dashboard.
- **Dashboard.** KPI tiles (MRR, paying customers, ARPA, logo churn, gross MRR churn with quick ratio, 12-month NRR), MRR over time with price changes marked, logo churn by plan, a monthly movements chart with a waterfall bridge, a cohort heatmap, and the month's top movers.
- **Ask.** An agent with three tools (`list_tables`, `describe_table`, `run_sql`) answers questions in plain English. It can use Claude (Claude Opus 5.6 by default) or run offline, where six suggested questions map to vetted SQL that runs live against the database. Steps stream to the page as they happen.

## The planted story

The seed has a story in it so that the agent has something real to find. On 2026-02-10 Quillstack raises Growth monthly from $49 to $59, and existing subscribers move to the new price at their March renewal. In March:

- logo churn hits 8.9%, against a 3.8% average over the six months before;
- 36 of the 56 customers who churn are on Growth monthly, and 26 of those 36 give "too_expensive" as the reason;
- 99 customers accept the new price (+$990 MRR), 14 downgrade (−$420) and 36 leave (−$1,764).

Growth annual, whose price didn't change, loses no one. Every one of those numbers comes from a query over the ingested events. In Claude mode, the system prompt names no dates, plans or prices from this dataset. It only lists the usual dimensions for breaking a change down: plan, interval, channel, cancellation feedback and price changes. The offline engine's plan for this question was written in advance, but its numbers come from live queries too.

## Architecture

```mermaid
flowchart LR
  subgraph Sources
    S[Stripe test mode<br/>stripe listen]
    G[Seed generator<br/>scripts/seed.ts]
  end
  S -- signed webhook --> W
  G -- signed, same path --> W
  W["/api/webhooks/stripe<br/>verify → store → apply"] --> PG[(Postgres)]
  PG --> V[views<br/>monthly_mrr<br/>customer_mrr_monthly]
  V --> D[Dashboard<br/>server components]
  subgraph Agent
    A["/api/ask<br/>NDJSON stream"] --> T[list_tables · describe_table · run_sql]
  end
  T -- read-only role --> PG
  C[Claude API] <--> A
  O[Offline engine<br/>vetted SQL] --> A
```

**Data model** (Prisma, `prisma/schema.prisma`):

| Table | Holds |
|---|---|
| `stripe_events` | every webhook received, verbatim, keyed by Stripe event id; status, processing note |
| `customers` | Stripe customers (email hidden from the agent) |
| `prices` | plan, interval, amount, version; the price change is version 2 |
| `subscriptions` | current state, MRR in cents, cancel reason and feedback |
| `invoices` | paid and failed invoices |
| `mrr_movements` | one row per MRR change: kind, delta, before/after, plan before/after |
| `monthly_mrr` *(view)* | start/end MRR and customers per month, split by movement kind |
| `customer_mrr_monthly` *(view)* | each customer's MRR and plan at the end of every month since signup |

## What's interesting

- **One ingestion path.** The seed doesn't insert rows. It signs every generated event with the webhook secret and pushes it through the same handler Stripe would hit, either in-process or over HTTP with `--http`. If the dashboard is right for the seed, it's right for webhooks.
- **Idempotency is an insert, not a lookup.** Each event is stored with `INSERT … ON CONFLICT DO NOTHING` inside the same transaction that applies it. Zero rows inserted means "seen before", so the event is acknowledged and skipped. If applying it fails, the whole transaction rolls back, including the event row, and Stripe's retry starts clean. Re-running the full seed reports 25,788 duplicates and changes nothing.
- **Concurrency and ordering.** Changes to one customer take a row lock first, so two subscription events for the same customer can't interleave. Events older than the subscription's last applied event are stored but ignored, which handles Stripe's out-of-order delivery.
- **UTC everywhere.** The Prisma pg adapter sends timestamps without an offset, so a Postgres session in a local timezone (the Windows installer defaults to the OS zone) silently shifts every stored time. Pulse sets `timezone=UTC` on the database and on both connection pools. Event times are checked against Stripe's own `created` value.
- **MRR movements are derived when events land.** The handler compares the customer's total MRR before and after the event and records the movement kind. Reporting is then simple aggregation, not a replay of the event history.
- **The views are the single source of truth.** The dashboard and the agent read the same `monthly_mrr` and `customer_mrr_monthly` views, so a number in a chart and a number in an answer can't disagree.
- **Column comments are the agent's data dictionary.** Every table, view and column has a `COMMENT ON`, and `describe_table` returns them along with sample rows. The agent learns, for example, that `delta_cents` is signed and that churn is negative, from the database itself.
- **Read-only SQL has four layers.**
  1. The runner accepts one `SELECT` or `WITH` statement and nothing else.
  2. It runs inside `BEGIN READ ONLY` with a 5 s statement timeout, wrapped in an outer `LIMIT 501` so results are capped at 500 rows.
  3. It connects as `pulse_readonly`, a role with `default_transaction_read_only` and its own timeout.
  4. That role has column-level grants: it can't read customer emails or raw webhook payloads.

  `npm run verify` checks each layer, including a `DELETE` hidden in a CTE and an `UPDATE` sent straight to the pool, bypassing the runner.
- **Offline mode runs real SQL.** Without an API key, the six suggested questions follow a written plan. The queries are vetted, but they run live, and the answers are templates filled from their results. Nothing is canned, so the offline answers change if the data does.
- **Charts pick themselves.** Each result gets a chart chosen from its shape: a time column gives a line, a category gives horizontal bars, money is preferred over counts, and a second series is only added when it shares the unit and scale. The palettes were checked for colour-blind separation and contrast on the dark surface.

## Run it locally

Requires Node 20 or later and PostgreSQL 15 or later (developed on Node 24 and PostgreSQL 17).

1. Install PostgreSQL and note the password you give the `postgres` user.
2. Copy `.env.example` to `.env.local` and fill in `DATABASE_URL`. Pick your own password for `READONLY_DATABASE_URL` and your own `STRIPE_WEBHOOK_SECRET`. Any `whsec_…` string works for the seed.
3. Install and set up:

   ```bash
   npm install
   npm run db:setup    # creates the database, applies migrations, creates the read-only role
   npm run db:seed     # generates and ingests ~26k events (about 2 minutes)
   npm run dev
   ```

4. Open http://localhost:3000.

`npm run db:seed -- --reset` empties the tables first. `npm run db:seed -- --http http://localhost:3000` sends every event over HTTP to the running app instead of calling the handler in-process.

The seed ends on 2026-12-20. `npm run db:advance` adds a small batch of events (about 25) for every finished day since then, so the dashboard stays current. On Vercel, a daily cron job (`vercel.json`) does the same. Event ids come from the date, so running it twice adds nothing, and existing events are never re-dated. Routine renewals are left out of these batches to keep the database small.

### Checks

```bash
npm run verify                                   # read-only SQL guards
npm run verify -- --http http://localhost:3000   # plus the webhook: processed, duplicate, tampered, wrong secret, unsigned
npm run typecheck && npm run lint && npm run build
```

### Using Claude for Ask

The Ask page works offline out of the box. To let Claude answer any question:

```bash
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

If you sign in with `ant` rather than setting a key, also set `PULSE_ENGINE=claude` in `.env.local`, so the app offers the Claude engine. The default model is `claude-opus-5-6` with adaptive thinking (summaries stream to the page), medium effort, strict tool schemas and a cached system prompt. Requests opt into server-side refusal fallbacks. Claude Opus 5.6 needs 30-day data retention; under zero data retention set `PULSE_MODEL=claude-opus-5-5`. Each answer shows its token use and cost.

The Claude engine type-checks and follows the documented tool-use loop, but it hasn't yet been run against the live API. The screenshots and results above come from the offline engine.

### Real Stripe test mode

Pulse also ingests real Stripe events. It only accepts **test mode** and refuses live keys.

1. **Keys.** In the Stripe Dashboard, turn on Test mode and open Developers → API keys. Put the secret key in `.env.local` as `STRIPE_SECRET_KEY="sk_test_…"`. The publishable key can go in `STRIPE_PUBLISH_KEY`, but Pulse doesn't use it yet. Then check them (this is read-only):

   ```bash
   npm run stripe:setup -- --check
   ```

2. **Webhook, local.** Stripe can't reach `localhost`, so the [Stripe CLI](https://docs.stripe.com/stripe-cli) forwards events for you. Install it (`winget install Stripe.StripeCli` on Windows, `brew install stripe/stripe-cli/stripe` on macOS), then:

   ```bash
   stripe login
   stripe listen --forward-to localhost:3000/api/webhooks/stripe
   ```

   `stripe listen` prints a signing secret (`whsec_…`). Put it in `.env.local` as `STRIPE_WEBHOOK_SECRET` and restart `npm run dev`. Keep `stripe listen` running while you work. If `npm run dev` picked another port, use that port in the URL.

3. **Make some events.**

   ```bash
   npm run stripe:setup                # creates Pulse's 3 plans and 6 prices in your test account (safe to re-run)
   npm run stripe:setup -- --demo 5    # 5 test customers with subscriptions (card pm_card_visa), then one upgrade and one cancellation
   ```

   The events show up on the Webhooks page as they arrive, and the dashboard counts them in the current month. You can also create customers and subscriptions in the Dashboard, or use `stripe trigger`. Event types Pulse doesn't use are stored and marked ignored.

   Missed some because `stripe listen` wasn't running? `npm run stripe:setup -- --backfill` pulls the last 30 days of events from the API and sends them through the same webhook handler. Events already stored come back as duplicates.

4. **Webhook, deployed.** A deployed copy needs a public `https` URL. Either add it in the Dashboard (Developers → Webhooks → Add endpoint, URL `https://<your-app>/api/webhooks/stripe`, with the events listed in `src/lib/stripe.ts`), or run:

   ```bash
   npm run stripe:setup -- --endpoint https://<your-app>/api/webhooks/stripe
   ```

   Either way, set that endpoint's signing secret as `STRIPE_WEBHOOK_SECRET` where the app runs.

Test-mode events land in the same database as the seed. `npm run db:seed -- --reset` takes the database back to the seed only.

## Deploy on Vercel

1. Import the repo in Vercel and add a Neon database from the project's Storage tab. The integration sets `DATABASE_URL` and `DATABASE_URL_UNPOOLED`; nothing else is required.
2. Deploy. Vercel runs `npm run vercel-build`, which applies migrations, creates the agent's read-only role, loads the demo data if the database is empty (a few minutes, first deploy only), then runs `next build`.

The read-only role's password and the webhook signing secret are derived from the database password with HMAC-SHA256 (`src/lib/secrets.ts`), so there is nothing to invent or paste. Set `READONLY_DATABASE_URL` or `STRIPE_WEBHOOK_SECRET` to override them; for a real Stripe endpoint, use the signing secret Stripe gives you. Add `ANTHROPIC_API_KEY` to switch the Ask page from offline mode to Claude.

## Stack

Next.js 16 (App Router, partial prerendering) · React 19 · TypeScript · Tailwind CSS 4 · PostgreSQL · Prisma 7 with the `pg` driver adapter · Stripe SDK (webhook verification) · Anthropic TypeScript SDK (tool use) · zod. The charts are hand-written SVG with no chart library.

## Project layout

```
prisma/                schema, migrations (tables, then views and column comments)
scripts/               db-setup, seed, verify
src/lib/ingest.ts      webhook verification, idempotency, event → state + MRR movements
src/lib/seed/          deterministic event generator
src/lib/metrics.ts     dashboard queries
src/lib/agent/         SQL runner, tools, Claude loop, offline plans
src/app/               pages and API routes
src/components/        dashboard, charts, ask UI
```
