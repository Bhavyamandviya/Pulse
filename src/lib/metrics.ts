import { db } from "./db";

// Dashboard queries. All of them read from the two SQL views (monthly_mrr, customer_mrr_monthly)
// or straight from mrr_movements, so the dashboard and the agent see the same numbers.
// Money leaves this module in dollars, months as "YYYY-MM".

const ym = (d: Date) => d.toISOString().slice(0, 7);

export type MonthRow = {
  month: string;
  startMrr: number;
  newMrr: number;
  expansion: number;
  reactivation: number;
  contraction: number;
  churn: number;
  endMrr: number;
  startCustomers: number;
  newCustomers: number;
  reactivatedCustomers: number;
  churnedCustomers: number;
  endCustomers: number;
};

export async function monthlyMrr(): Promise<MonthRow[]> {
  const rows = await db().$queryRaw<
    {
      month: Date;
      start_mrr: number;
      new_mrr: number;
      expansion: number;
      reactivation: number;
      contraction: number;
      churn: number;
      end_mrr: number;
      start_customers: number;
      new_customers: number;
      reactivated_customers: number;
      churned_customers: number;
      end_customers: number;
    }[]
  >`
    SELECT month,
      start_mrr_cents / 100.0::float8 AS start_mrr, new_mrr_cents / 100.0::float8 AS new_mrr,
      expansion_mrr_cents / 100.0::float8 AS expansion, reactivation_mrr_cents / 100.0::float8 AS reactivation,
      contraction_mrr_cents / 100.0::float8 AS contraction, churned_mrr_cents / 100.0::float8 AS churn,
      end_mrr_cents / 100.0::float8 AS end_mrr,
      start_customers, new_customers, reactivated_customers, churned_customers, end_customers
    FROM monthly_mrr ORDER BY month`;
  return rows.map((r) => ({
    month: ym(r.month),
    startMrr: Number(r.start_mrr),
    newMrr: Number(r.new_mrr),
    expansion: Number(r.expansion),
    reactivation: Number(r.reactivation),
    contraction: Number(r.contraction),
    churn: Number(r.churn),
    endMrr: Number(r.end_mrr),
    startCustomers: r.start_customers,
    newCustomers: r.new_customers,
    reactivatedCustomers: r.reactivated_customers,
    churnedCustomers: r.churned_customers,
    endCustomers: r.end_customers,
  }));
}

export type DataRange = { lastEventAt: string | null; lastFullMonth: string | null; currentMonth: string | null };

export async function dataRange(): Promise<DataRange> {
  const [r] = await db().$queryRaw<{ last: Date | null }[]>`SELECT max(occurred_at) AS last FROM mrr_movements`;
  if (!r?.last) return { lastEventAt: null, lastFullMonth: null, currentMonth: null };
  const cur = new Date(Date.UTC(r.last.getUTCFullYear(), r.last.getUTCMonth(), 1));
  const prev = new Date(Date.UTC(cur.getUTCFullYear(), cur.getUTCMonth() - 1, 1));
  return { lastEventAt: r.last.toISOString(), lastFullMonth: ym(prev), currentMonth: ym(cur) };
}

/** Net revenue retention over the trailing 12 months, ending at the given month. */
export async function nrr12(endMonth: string): Promise<number | null> {
  const [r] = await db().$queryRaw<{ nrr: number | null }[]>`
    WITH t AS (SELECT (${endMonth + "-01"}::date - interval '12 months')::date AS then_m, ${endMonth + "-01"}::date AS now_m)
    SELECT (sum(n.mrr_cents)::float8 / NULLIF(sum(b.mrr_cents), 0)) AS nrr
    FROM customer_mrr_monthly b
    JOIN t ON b.month = t.then_m
    LEFT JOIN customer_mrr_monthly n ON n.customer_id = b.customer_id AND n.month = t.now_m
    WHERE b.mrr_cents > 0`;
  return r?.nrr == null ? null : Number(r.nrr);
}

export type PlanChurnRow = { month: string; plan: string; startCustomers: number; churned: number; churnedMrr: number };

export async function churnByPlan(): Promise<PlanChurnRow[]> {
  const rows = await db().$queryRaw<{ month: Date; plan: string; start_customers: number; churned: number; churned_mrr: number }[]>`
    WITH base AS (
      SELECT (month + interval '1 month')::date AS month, plan, count(*)::int AS start_customers
      FROM customer_mrr_monthly WHERE mrr_cents > 0 GROUP BY 1, 2
    ),
    ch AS (
      SELECT month, plan_before AS plan, count(*)::int AS churned, (-sum(delta_cents) / 100.0)::float8 AS churned_mrr
      FROM mrr_movements WHERE kind = 'churn' GROUP BY 1, 2
    )
    SELECT b.month, b.plan, b.start_customers, COALESCE(ch.churned, 0) AS churned, COALESCE(ch.churned_mrr, 0) AS churned_mrr
    FROM base b LEFT JOIN ch USING (month, plan)
    WHERE b.month <= (SELECT max(month) FROM monthly_mrr)
    ORDER BY 1, 2`;
  return rows.map((r) => ({
    month: ym(r.month),
    plan: r.plan,
    startCustomers: r.start_customers,
    churned: r.churned,
    churnedMrr: Number(r.churned_mrr),
  }));
}

export type CohortRow = { cohort: string; size: number; startMrr: number; cells: { offset: number; logo: number; revenue: number }[] };

export async function cohorts(limit = 15): Promise<CohortRow[]> {
  const rows = await db().$queryRaw<{ cohort: Date; offset: number; active: number; size: number; mrr: number; start_mrr: number }[]>`
    WITH c AS (
      SELECT cohort_month, months_since_start,
        count(*) FILTER (WHERE mrr_cents > 0)::int AS active,
        sum(mrr_cents)::float8 / 100 AS mrr
      FROM customer_mrr_monthly GROUP BY 1, 2
    ),
    s AS (SELECT cohort_month, active AS size, mrr AS start_mrr FROM c WHERE months_since_start = 0)
    SELECT c.cohort_month AS cohort, c.months_since_start AS "offset", c.active, s.size, c.mrr, s.start_mrr
    FROM c JOIN s USING (cohort_month)
    WHERE c.cohort_month >= (SELECT max(cohort_month) FROM s) - make_interval(months => ${limit - 1})
    ORDER BY 1, 2`;
  const map = new Map<string, CohortRow>();
  for (const r of rows) {
    const key = ym(r.cohort);
    if (!map.has(key)) map.set(key, { cohort: key, size: r.size, startMrr: Number(r.start_mrr), cells: [] });
    map.get(key)!.cells.push({
      offset: r.offset,
      logo: r.size ? r.active / r.size : 0,
      revenue: r.start_mrr ? Number(r.mrr) / Number(r.start_mrr) : 0,
    });
  }
  return [...map.values()];
}

export type Mover = {
  customerId: string;
  company: string;
  kind: string;
  delta: number;
  mrrAfter: number;
  planBefore: string | null;
  planAfter: string | null;
  at: string;
};

export async function topMovers(days = 30, limit = 10): Promise<Mover[]> {
  const rows = await db().$queryRaw<
    { customer_id: string; company: string | null; kind: string; delta: number; mrr_after: number; plan_before: string | null; plan_after: string | null; occurred_at: Date }[]
  >`
    SELECT m.customer_id, c.company, m.kind::text AS kind, m.delta_cents / 100.0::float8 AS delta,
      m.mrr_after_cents / 100.0::float8 AS mrr_after, m.plan_before, m.plan_after, m.occurred_at
    FROM mrr_movements m JOIN customers c ON c.id = m.customer_id
    WHERE m.occurred_at > (SELECT max(occurred_at) FROM mrr_movements) - make_interval(days => ${days})
      AND m.kind IN ('expansion', 'contraction', 'churn')
    ORDER BY abs(m.delta_cents) DESC, m.occurred_at DESC
    LIMIT ${limit}`;
  return rows.map((r) => ({
    customerId: r.customer_id,
    company: r.company ?? r.customer_id,
    kind: r.kind,
    delta: Number(r.delta),
    mrrAfter: Number(r.mrr_after),
    planBefore: r.plan_before,
    planAfter: r.plan_after,
    at: r.occurred_at.toISOString(),
  }));
}

export type IngestStats = {
  total: number;
  byStatus: Record<string, number>;
  recent: { id: string; type: string; status: string; createdAt: string; receivedAt: string; note: string | null }[];
};

export async function ingestStats(): Promise<IngestStats> {
  const [counts, recent] = await Promise.all([
    db().stripeEvent.groupBy({ by: ["status"], _count: { _all: true } }),
    db().stripeEvent.findMany({
      orderBy: [{ receivedAt: "desc" }, { createdAt: "desc" }],
      take: 8,
      select: { id: true, type: true, status: true, createdAt: true, receivedAt: true, note: true },
    }),
  ]);
  const byStatus: Record<string, number> = {};
  for (const c of counts) byStatus[c.status] = c._count._all;
  return {
    total: Object.values(byStatus).reduce((a, b) => a + b, 0),
    byStatus,
    recent: recent.map((e) => ({ ...e, createdAt: e.createdAt.toISOString(), receivedAt: e.receivedAt.toISOString() })),
  };
}

export type PriceChange = { month: string; at: string; plan: string; interval: string; from: number; to: number };

/** List-price changes: every price that replaced an earlier version of the same plan and interval. */
export async function priceChanges(): Promise<PriceChange[]> {
  const rows = await db().$queryRaw<{ created_at: Date; plan: string; interval: string; from_amount: number; to_amount: number }[]>`
    SELECT p.created_at, p.plan, p.interval, prev.unit_amount AS from_amount, p.unit_amount AS to_amount
    FROM prices p
    JOIN LATERAL (
      SELECT unit_amount FROM prices q
      WHERE q.plan = p.plan AND q.interval = p.interval AND q.version < p.version
      ORDER BY q.version DESC LIMIT 1
    ) prev ON true
    ORDER BY p.created_at`;
  return rows.map((r) => ({
    month: ym(r.created_at),
    at: r.created_at.toISOString(),
    plan: r.plan,
    interval: r.interval,
    from: r.from_amount / 100,
    to: r.to_amount / 100,
  }));
}
