import { executeTool, stepId } from "./tools";
import { runSql } from "./sql";
import type { Cell, ChartHint, Emit, QueryResult } from "./types";

// Offline engine: no LLM. Each suggested question maps to a vetted analysis plan (a few SQL
// queries) and an answer template filled from the live results. The queries run through the same
// read-only runner and emit the same events as the Claude engine, so the demo is real SQL over real
// data, just with the reasoning written in advance.

type Step =
  | { tool: "list_tables"; think?: string }
  | { tool: "describe_table"; name: string; think?: string }
  | { tool: "run_sql"; title: string; sql: string; chart: ChartHint; think?: string };

type Ctx = { lastFull: string; current: string };
type Plan = {
  id: string;
  question: string;
  keywords: string[];
  steps: (c: Ctx) => Step[];
  answer: (r: QueryResult[], c: Ctx) => string;
};

// ---------- helpers for answer templates ----------

const rowsOf = (r: QueryResult | undefined) =>
  (r?.rows ?? []).map((row) => Object.fromEntries(r!.columns.map((c, i) => [c.name, row[i]])) as Record<string, Cell>);
const num = (v: Cell | undefined) => (typeof v === "number" ? v : v == null ? 0 : Number(v) || 0);
const usd = (n: number) => `${n < 0 ? "−" : ""}$${Math.abs(Math.round(n)).toLocaleString("en-US")}`;
const pct = (n: number, d = 1) => `${n.toFixed(d)}%`;
const customers = (n: number) => `${n.toLocaleString("en-US")} customer${n === 1 ? "" : "s"}`;
const LABEL: Record<string, string> = {
  starter: "Starter",
  growth: "Growth",
  scale: "Scale",
  enterprise: "Enterprise",
  organic: "Organic",
  paid_search: "Paid search",
  referral: "Referral",
  partner: "Partner",
  outbound: "Outbound",
};
const label = (v: Cell | undefined) => LABEL[String(v)] ?? String(v ?? "–");
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthName = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const addMonths = (ym: string, n: number) => {
  const d = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};

// ---------- the plans ----------

export const PLANS: Plan[] = [
  {
    id: "march-churn",
    question: "Why did churn spike in March 2026?",
    keywords: ["churn", "spike", "march", "why"],
    steps: () => [
      { tool: "list_tables", think: "I'll start with what's in the database, then confirm the spike before looking for a cause." },
      { tool: "describe_table", name: "mrr_movements", think: "mrr_movements has one row per MRR change, which is the right grain for churn." },
      {
        tool: "run_sql",
        think: "First, is March really an outlier? Monthly logo churn and churned MRR around it.",
        title: "Churn by month",
        chart: "line",
        sql: `SELECT to_char(month, 'YYYY-MM') AS month,
       round(100.0 * churned_customers / NULLIF(start_customers, 0), 1) AS logo_churn_pct,
       churned_customers,
       round(-churned_mrr_cents / 100.0) AS churned_mrr
FROM monthly_mrr
WHERE month BETWEEN date '2025-09-01' AND date '2026-08-01'
ORDER BY month`,
      },
      {
        tool: "run_sql",
        think: "It is. Which plans and billing intervals did the March churners come from, compared with a normal month?",
        title: "Churned customers by plan and interval",
        chart: "bar",
        sql: `SELECT m.plan_before || ' ' || s.interval || 'ly' AS segment,
       count(*) FILTER (WHERE m.month = date '2026-03-01') AS churned_mar_2026,
       round(count(*) FILTER (WHERE m.month BETWEEN date '2025-09-01' AND date '2026-02-01') / 6.0, 1) AS avg_per_month_before
FROM mrr_movements m
JOIN subscriptions s ON s.id = m.subscription_id
WHERE m.kind = 'churn'
GROUP BY 1
ORDER BY churned_mar_2026 DESC`,
      },
      {
        tool: "run_sql",
        think: "Growth monthly dominates. What did those customers say when they cancelled?",
        title: "Cancellation feedback, Growth monthly churners",
        chart: "bar",
        sql: `SELECT COALESCE(s.cancel_feedback, s.cancel_reason) AS feedback,
       count(*) FILTER (WHERE m.month = date '2026-03-01') AS mar_2026,
       count(*) FILTER (WHERE m.month BETWEEN date '2025-09-01' AND date '2026-02-01') AS prior_6_months
FROM mrr_movements m
JOIN subscriptions s ON s.id = m.subscription_id
WHERE m.kind = 'churn' AND m.plan_before = 'growth' AND s.interval = 'month'
GROUP BY 1
ORDER BY mar_2026 DESC`,
      },
      {
        tool: "run_sql",
        think: "Price is the stated reason. Did the price change?",
        title: "Price history",
        chart: "none",
        sql: `SELECT plan, interval, version, unit_amount / 100.0 AS price_usd, created_at::date AS created, active
FROM prices
ORDER BY plan, interval, version`,
      },
      {
        tool: "run_sql",
        think: "Growth monthly went from $49 to $59 in February. How did the rest of that base react in March?",
        title: "Growth monthly customers in March 2026",
        chart: "bar",
        sql: `SELECT m.kind,
       COALESCE(m.plan_after, 'left') AS moved_to,
       count(*) AS customers,
       round(sum(m.delta_cents) / 100.0) AS mrr_change
FROM mrr_movements m
JOIN subscriptions s ON s.id = m.subscription_id
WHERE m.month = date '2026-03-01' AND m.plan_before = 'growth' AND s.interval = 'month'
GROUP BY 1, 2
ORDER BY customers DESC`,
      },
    ],
    answer: (r) => {
      const annualLine = (gy: Record<string, Cell> | undefined) => {
        const m = num(gy?.churned_mar_2026);
        const b = num(gy?.avg_per_month_before);
        if (m === 0 && b === 0) return "Growth annual, whose price did not change, lost no customers in March or in the six months before.";
        return `Growth annual, whose price did not change, lost ${customers(m)} in March against ${b ? `about ${b} a month before` : "none in the six months before"}.`;
      };
      const months = rowsOf(r[0]);
      const mar = months.find((x) => x.month === "2026-03");
      const before = months.filter((x) => String(x.month) >= "2025-09" && String(x.month) <= "2026-02");
      const avgPct = before.reduce((s, x) => s + num(x.logo_churn_pct), 0) / Math.max(1, before.length);
      const avgMrr = before.reduce((s, x) => s + num(x.churned_mrr), 0) / Math.max(1, before.length);
      const seg = rowsOf(r[1]);
      const totalMar = seg.reduce((s, x) => s + num(x.churned_mar_2026), 0);
      const gm = seg.find((x) => x.segment === "growth monthly");
      const gy = seg.find((x) => x.segment === "growth yearly");
      const fb = rowsOf(r[2]);
      const te = fb.find((x) => x.feedback === "too_expensive");
      const fbMar = fb.reduce((s, x) => s + num(x.mar_2026), 0);
      const fbPrior = fb.reduce((s, x) => s + num(x.prior_6_months), 0);
      const prices = rowsOf(r[3]);
      const v2 = prices.find((x) => x.plan === "growth" && x.interval === "month" && num(x.version) === 2);
      const v1 = prices.find((x) => x.plan === "growth" && x.interval === "month" && num(x.version) === 1);
      const moves = rowsOf(r[4]);
      const exp = moves.filter((x) => x.kind === "expansion");
      const down = moves.filter((x) => x.kind === "contraction");
      const lost = moves.filter((x) => x.kind === "churn");
      const sum = (xs: typeof moves, k: string) => xs.reduce((s, x) => s + num(x[k]), 0);
      return [
        `**March 2026 churn was a price reaction:** logo churn hit ${pct(num(mar?.logo_churn_pct))}, against a ${pct(avgPct)} average over the six months before, and ${usd(num(mar?.churned_mrr))} of MRR churned (${(num(mar?.churned_mrr) / Math.max(1, avgMrr)).toFixed(1)}× normal).`,
        ``,
        `- **One segment drove it.** ${num(gm?.churned_mar_2026)} of the ${totalMar} customers who churned in March were on Growth monthly, which normally loses about ${num(gm?.avg_per_month_before)} a month.`,
        `- **They said it was price.** ${num(te?.mar_2026)} of ${fbMar} Growth monthly churners in March picked "too_expensive", compared with ${num(te?.prior_6_months)} of ${fbPrior} over the previous six months combined.`,
        v1 && v2
          ? `- **The trigger was a list-price increase.** Growth monthly went from $${num(v1.price_usd)} to $${num(v2.price_usd)} (price version 2, created ${String(v2.created)}), and existing subscribers moved to it at their March renewal. ${annualLine(gy)}`
          : `- **The price history shows a Growth monthly increase just before the spike.**`,
        `- **Net effect on that base in March:** ${customers(sum(exp, "customers"))} accepted the new price (${usd(sum(exp, "mrr_change"))} expansion MRR), ${sum(down, "customers")} downgraded (${usd(sum(down, "mrr_change"))}) and ${sum(lost, "customers")} left (${usd(sum(lost, "mrr_change"))}). In March alone the increase ${sum(exp, "mrr_change") + sum(down, "mrr_change") + sum(lost, "mrr_change") >= 0 ? "added more MRR than it cost, but lost customers" : "cost more MRR than it added"}; it pays back only if the customers who stayed keep paying the higher price.`,
      ].join("\n");
    },
  },
  {
    id: "mrr-growth",
    question: "How has MRR grown over the last 12 months, and what drove it?",
    keywords: ["mrr", "grow", "growth", "12", "year", "drove", "revenue"],
    steps: (c) => [
      {
        tool: "run_sql",
        think: `MRR at the end of each month, ${monthName(addMonths(c.lastFull, -12))} to ${monthName(c.lastFull)} (the last complete month).`,
        title: "End-of-month MRR",
        chart: "line",
        sql: `SELECT to_char(month, 'YYYY-MM') AS month,
       round(end_mrr_cents / 100.0) AS mrr,
       round((end_mrr_cents - start_mrr_cents) / 100.0) AS net_new_mrr,
       end_customers AS customers
FROM monthly_mrr
WHERE month BETWEEN date '${addMonths(c.lastFull, -12)}-01' AND date '${c.lastFull}-01'
ORDER BY month`,
      },
      {
        tool: "run_sql",
        think: "Now the components of that change, summed over the twelve months.",
        title: "MRR movements, last 12 months",
        chart: "bar",
        sql: `SELECT kind AS movement, count(*) AS events, round(sum(delta_cents) / 100.0) AS mrr
FROM mrr_movements
WHERE month BETWEEN date '${addMonths(c.lastFull, -11)}-01' AND date '${c.lastFull}-01'
GROUP BY kind
ORDER BY mrr DESC`,
      },
    ],
    answer: (r, c) => {
      const m = rowsOf(r[0]);
      const first = m[0];
      const last = m[m.length - 1];
      const g = num(first?.mrr) ? num(last?.mrr) / num(first?.mrr) : 0;
      const cmgr = g > 0 ? Math.pow(g, 1 / 12) - 1 : 0;
      const mv = Object.fromEntries(rowsOf(r[1]).map((x) => [String(x.movement), num(x.mrr)]));
      const gross = (mv.new ?? 0) + (mv.expansion ?? 0) + (mv.reactivation ?? 0);
      const lost = -((mv.churn ?? 0) + (mv.contraction ?? 0));
      return [
        `**MRR grew ${((g - 1) * 100).toFixed(0)}% in twelve months**, from ${usd(num(first?.mrr))} at the end of ${monthName(addMonths(c.lastFull, -12))} to ${usd(num(last?.mrr))} at the end of ${monthName(c.lastFull)}: about ${pct(cmgr * 100)} compounded per month.`,
        ``,
        `- **New business is the engine:** ${usd(mv.new ?? 0)} of new MRR, ${gross ? Math.round(((mv.new ?? 0) / gross) * 100) : 0}% of everything added.`,
        `- **Expansion added ${usd(mv.expansion ?? 0)}** and win-backs ${usd(mv.reactivation ?? 0)}.`,
        `- **Churn and downgrades took back ${usd(lost)}** (${usd(-(mv.churn ?? 0))} churn, ${usd(-(mv.contraction ?? 0))} contraction), so for every dollar lost the business added ${lost ? (gross / lost).toFixed(1) : "–"} (quick ratio).`,
        `- Paying customers went from ${num(first?.customers).toLocaleString("en-US")} to ${num(last?.customers).toLocaleString("en-US")}.`,
      ].join("\n");
    },
  },
  {
    id: "plan-nrr",
    question: "Which plan has the best net revenue retention?",
    keywords: ["plan", "nrr", "retention", "net", "revenue", "best"],
    steps: (c) => [
      { tool: "describe_table", name: "customer_mrr_monthly", think: "Net revenue retention needs each customer's MRR twelve months apart; customer_mrr_monthly has exactly that." },
      {
        tool: "run_sql",
        think: `Take everyone paying in ${monthName(addMonths(c.lastFull, -12))}, grouped by the plan they were on, and compare their MRR then with their MRR in ${monthName(c.lastFull)}.`,
        title: "12-month net revenue retention by starting plan",
        chart: "bar",
        sql: `SELECT b.plan AS plan_12_months_ago,
       count(*) AS customers,
       round(sum(b.mrr_cents) / 100.0) AS mrr_then,
       round(sum(COALESCE(n.mrr_cents, 0)) / 100.0) AS mrr_now,
       round(100.0 * sum(COALESCE(n.mrr_cents, 0)) / sum(b.mrr_cents), 1) AS nrr_pct,
       round(100.0 * count(*) FILTER (WHERE n.mrr_cents > 0) / count(*), 1) AS logo_retention_pct
FROM customer_mrr_monthly b
LEFT JOIN customer_mrr_monthly n
  ON n.customer_id = b.customer_id AND n.month = date '${c.lastFull}-01'
WHERE b.month = date '${addMonths(c.lastFull, -12)}-01' AND b.mrr_cents > 0
GROUP BY b.plan
ORDER BY nrr_pct DESC`,
      },
    ],
    answer: (r, c) => {
      const rows = rowsOf(r[0]);
      const best = rows[0];
      return [
        `**${label(best?.plan_12_months_ago)} has the best net revenue retention: ${pct(num(best?.nrr_pct))}** over the twelve months to ${monthName(c.lastFull)}.`,
        ``,
        ...rows.map(
          (x) =>
            `- **${label(x.plan_12_months_ago)}:** ${pct(num(x.nrr_pct))} NRR, ${pct(num(x.logo_retention_pct))} of ${num(x.customers)} customers still paying (${usd(num(x.mrr_then))} → ${usd(num(x.mrr_now))}).`,
        ),
        best
          ? `- NRR above logo retention means the customers who stayed now pay more: ${pct(num(best.logo_retention_pct))} of ${label(best.plan_12_months_ago)} customers kept ${pct(num(best.nrr_pct))} of the revenue. Customers are grouped by their plan a year ago, so upgrades out of a plan count as that plan's expansion.`
          : "",
      ]
        .filter(Boolean)
        .join("\n");
    },
  },
  {
    id: "top-expansion",
    question: "Who were our top 10 expansion customers this year?",
    keywords: ["top", "expansion", "customers", "biggest", "expand", "upsell"],
    steps: (c) => [
      {
        tool: "run_sql",
        think: `Sum each customer's expansion movements since January ${c.lastFull.slice(0, 4)}, then rank.`,
        title: `Expansion MRR by customer, ${c.lastFull.slice(0, 4)}`,
        chart: "bar",
        sql: `SELECT c.company,
       round(sum(m.delta_cents) / 100.0) AS expansion_mrr,
       count(*) AS expansions,
       (SELECT round(sum(s.mrr_cents) / 100.0) FROM subscriptions s WHERE s.customer_id = c.id) AS mrr_now
FROM mrr_movements m
JOIN customers c ON c.id = m.customer_id
WHERE m.kind = 'expansion' AND m.month >= date '${c.lastFull.slice(0, 4)}-01-01'
GROUP BY c.id, c.company
ORDER BY expansion_mrr DESC, c.company
LIMIT 10`,
      },
      {
        tool: "run_sql",
        think: "Where does expansion come from overall: plan upgrades, or more workspaces on the same plan?",
        title: `Expansion by type, ${c.lastFull.slice(0, 4)}`,
        chart: "bar",
        sql: `SELECT CASE WHEN plan_before = plan_after THEN plan_after || ': more seats or a price change'
            ELSE plan_before || ' → ' || plan_after END AS expansion_type,
       count(*) AS events,
       round(sum(delta_cents) / 100.0) AS mrr
FROM mrr_movements
WHERE kind = 'expansion' AND month >= date '${c.lastFull.slice(0, 4)}-01-01'
GROUP BY 1
ORDER BY mrr DESC`,
      },
    ],
    answer: (r, c) => {
      const top = rowsOf(r[0]);
      const types = rowsOf(r[1]);
      const total = types.reduce((s, x) => s + num(x.mrr), 0);
      const topSum = top.reduce((s, x) => s + num(x.expansion_mrr), 0);
      const lead = types[0];
      return [
        `**${String(top[0]?.company ?? "–")} expanded the most in ${c.lastFull.slice(0, 4)}** (+${usd(num(top[0]?.expansion_mrr))} MRR); the top ten together added ${usd(topSum)}, ${total ? Math.round((topSum / total) * 100) : 0}% of all expansion this year.`,
        ``,
        ...top.map((x, i) => `${i + 1}. **${String(x.company)}**: +${usd(num(x.expansion_mrr))} over ${num(x.expansions)} change${num(x.expansions) === 1 ? "" : "s"}, now ${usd(num(x.mrr_now))}/mo`),
        ``,
        lead ? `- The biggest source of expansion overall: **${String(lead.expansion_type)}** (${usd(num(lead.mrr))} across ${num(lead.events)} events).` : "",
      ]
        .filter((l) => l !== undefined)
        .join("\n");
    },
  },
  {
    id: "annual-vs-monthly",
    question: "Do annual customers churn less than monthly ones?",
    keywords: ["annual", "monthly", "yearly", "interval", "billing"],
    steps: (c) => [
      {
        tool: "run_sql",
        think: "Compare subscriptions that started at least a year before the end of the data, so annual ones have had a chance to renew.",
        title: "Outcome by billing interval",
        chart: "bar",
        sql: `SELECT interval,
       count(*) AS subscriptions,
       round(100.0 * count(*) FILTER (WHERE status = 'canceled') / count(*), 1) AS canceled_pct,
       round(avg(mrr_cents) FILTER (WHERE status <> 'canceled') / 100.0) AS avg_mrr_if_active
FROM subscriptions
WHERE started_at < date '${addMonths(c.lastFull, -11)}-01'
GROUP BY interval
ORDER BY interval`,
      },
      {
        tool: "run_sql",
        think: "And how long do they last before cancelling?",
        title: "Months to cancellation",
        chart: "bar",
        sql: `SELECT interval,
       count(*) AS canceled,
       round(avg(extract(epoch FROM ended_at - started_at) / 2629800)::numeric, 1) AS avg_months_before_cancel,
       round(100.0 * count(*) FILTER (WHERE cancel_reason = 'payment_failed') / count(*), 1) AS involuntary_pct
FROM subscriptions
WHERE status = 'canceled'
GROUP BY interval
ORDER BY interval`,
      },
    ],
    answer: (r) => {
      const a = rowsOf(r[0]);
      const b = rowsOf(r[1]);
      const yr = a.find((x) => x.interval === "year");
      const mo = a.find((x) => x.interval === "month");
      const yb = b.find((x) => x.interval === "year");
      const mb = b.find((x) => x.interval === "month");
      return [
        `**Yes. ${pct(num(yr?.canceled_pct))} of annual subscriptions that started over a year ago have cancelled, against ${pct(num(mo?.canceled_pct))} of monthly ones.**`,
        ``,
        `- Annual customers who do leave stay longer first: ${num(yb?.avg_months_before_cancel)} months on average, versus ${num(mb?.avg_months_before_cancel)} for monthly.`,
        `- Failed payments account for ${pct(num(mb?.involuntary_pct))} of monthly cancellations and ${pct(num(yb?.involuntary_pct))} of annual ones.`,
        `- Active annual subscriptions average ${usd(num(yr?.avg_mrr_if_active))} MRR and monthly ones ${usd(num(mo?.avg_mrr_if_active))}. Most annual cancellations land at the first renewal, so the comparison only covers subscriptions old enough to have reached one.`,
      ].join("\n");
    },
  },
  {
    id: "channel-retention",
    question: "Which acquisition channel brings the stickiest customers?",
    keywords: ["channel", "acquisition", "sticky", "stickiest", "source", "marketing"],
    steps: () => [
      {
        tool: "run_sql",
        think: "Twelve-month logo retention by acquisition channel, for every cohort old enough to measure.",
        title: "12-month retention by acquisition channel",
        chart: "bar",
        sql: `SELECT c.acquisition_channel AS channel,
       count(*) AS customers,
       round(100.0 * count(*) FILTER (WHERE m12.mrr_cents > 0) / count(*), 1) AS retained_12m_pct,
       round(100.0 * sum(m12.mrr_cents) / sum(m0.mrr_cents), 1) AS revenue_retained_12m_pct
FROM customer_mrr_monthly m0
JOIN customer_mrr_monthly m12 ON m12.customer_id = m0.customer_id AND m12.months_since_start = 12
JOIN customers c ON c.id = m0.customer_id
WHERE m0.months_since_start = 0
GROUP BY 1
ORDER BY retained_12m_pct DESC`,
      },
    ],
    answer: (r) => {
      const rows = rowsOf(r[0]);
      const best = rows[0];
      const worst = rows[rows.length - 1];
      return [
        `**${label(best?.channel)} customers are the stickiest: ${pct(num(best?.retained_12m_pct))} are still paying a year after their first payment**, against ${pct(num(worst?.retained_12m_pct))} for ${label(worst?.channel).toLowerCase()}.`,
        ``,
        ...rows.map((x) => `- **${label(x.channel)}:** ${pct(num(x.retained_12m_pct))} of ${num(x.customers)} customers retained, ${pct(num(x.revenue_retained_12m_pct))} of revenue.`),
      ].join("\n");
    },
  },
  {
    id: "refunds",
    question: "How much have we refunded, and why did refunds spike in July 2026?",
    keywords: ["refund", "refunds", "refunded", "credit", "credits", "july", "outage"],
    steps: () => [
      { tool: "describe_table", name: "credit_notes", think: "Refunds are Stripe credit notes; let me check what the table records." },
      {
        tool: "run_sql",
        think: "Refunds and credits by month, to see how unusual July is.",
        title: "Refunds and credits by month",
        chart: "line",
        sql: `SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS month,
       count(*) AS credit_notes,
       round(sum(amount) / 100.0) AS refunded
FROM credit_notes
GROUP BY 1
ORDER BY 1`,
      },
      {
        tool: "run_sql",
        think: "July stands out. What were those credit notes for?",
        title: "Credit notes in July 2026, by memo",
        chart: "bar",
        sql: `SELECT COALESCE(memo, reason, 'other') AS memo,
       count(*) AS credit_notes,
       round(sum(amount) / 100.0) AS refunded
FROM credit_notes
WHERE created_at >= date '2026-07-01' AND created_at < date '2026-08-01'
GROUP BY 1
ORDER BY refunded DESC`,
      },
      {
        tool: "run_sql",
        think: "Which customers got the outage credits?",
        title: "Outage credits by customer plan",
        chart: "bar",
        sql: `SELECT s.plan,
       count(*) AS credit_notes,
       round(sum(cn.amount) / 100.0) AS credited,
       round(avg(cn.amount) / 100.0) AS avg_credit
FROM credit_notes cn
JOIN invoices i ON i.id = cn.invoice_id
JOIN subscriptions s ON s.id = i.subscription_id
WHERE cn.memo LIKE 'Service credit%'
GROUP BY s.plan
ORDER BY credited DESC`,
      },
      {
        tool: "run_sql",
        think: "And outside the outage, why do we refund?",
        title: "All refunds by reason",
        chart: "bar",
        sql: `SELECT COALESCE(reason, 'goodwill credit') AS reason,
       count(*) AS credit_notes,
       round(sum(amount) / 100.0) AS refunded
FROM credit_notes
GROUP BY 1
ORDER BY refunded DESC`,
      },
    ],
    answer: (r) => {
      const months = rowsOf(r[0]);
      const total = months.reduce((s, x) => s + num(x.refunded), 0);
      const jul = months.find((x) => x.month === "2026-07");
      const others = months.filter((x) => x.month !== "2026-07");
      const avg = others.reduce((s, x) => s + num(x.refunded), 0) / Math.max(1, others.length);
      const julMemos = rowsOf(r[1]);
      const outage = julMemos.find((x) => String(x.memo).startsWith("Service credit"));
      const byPlan = rowsOf(r[2]);
      const reasons = rowsOf(r[3]).filter((x) => x.reason !== "goodwill credit");
      return [
        `**We have refunded ${usd(total)} in total, and July 2026 alone was ${usd(num(jul?.refunded))}** (${num(jul?.credit_notes)} credit notes), against about ${usd(avg)} in a typical month.`,
        ``,
        outage
          ? `- **The spike was service credits for the 14 July 2026 outage:** ${num(outage.credit_notes)} credit notes worth ${usd(num(outage.refunded))}, memo "${String(outage.memo)}".`
          : `- July's credit notes are listed by memo above.`,
        byPlan.length
          ? `- **By the customer's plan today:** ${byPlan.map((x) => `${label(x.plan)} ${num(x.credit_notes)} (${usd(num(x.credited))}, about ${usd(num(x.avg_credit))} each)`).join(", ")}. Enterprise credits are the largest because they follow the contract value.`
          : null,
        reasons.length
          ? `- Outside the outage, refunds are small and steady: ${reasons.map((x) => `${String(x.reason).replace(/_/g, " ")} ${num(x.credit_notes)} (${usd(num(x.refunded))})`).join(", ")}.`
          : null,
        `- Refunds return cash but do not change MRR, so the outage shows up here and not in the MRR bridge.`,
      ]
        .filter((l) => l !== null)
        .join("\n");
    },
  },
  {
    id: "failed-payments",
    question: "How many failed payments did we recover?",
    keywords: ["failed", "payment", "payments", "recover", "recovered", "dunning", "involuntary"],
    steps: () => [
      {
        tool: "run_sql",
        think: "Each failed card attempt is an invoice.payment_failed event. How many per month?",
        title: "Failed payment attempts by month",
        chart: "line",
        sql: `SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS month,
       count(*) AS failed_attempts
FROM stripe_events
WHERE type = 'invoice.payment_failed'
GROUP BY 1
ORDER BY 1`,
      },
      {
        tool: "run_sql",
        think: "Now per invoice: a card invoice paid well after it was created was recovered on a retry; one still open was not. Enterprise invoices are on net-30 terms, so leave them out.",
        title: "Failed card invoices by outcome",
        chart: "bar",
        sql: `SELECT CASE WHEN i.status = 'paid' THEN 'recovered on retry'
            WHEN s.status = 'past_due' THEN 'still retrying'
            ELSE 'not recovered (canceled)' END AS outcome,
       count(*) AS invoices,
       round(sum(i.amount_due) / 100.0) AS amount,
       round(avg(extract(epoch FROM i.paid_at - i.created_at) / 86400)::numeric, 1) AS avg_days_to_recover
FROM invoices i
JOIN subscriptions s ON s.id = i.subscription_id
WHERE s.plan <> 'enterprise'
  AND (i.status = 'open' OR i.paid_at > i.created_at + interval '1 hour')
GROUP BY 1
ORDER BY invoices DESC`,
      },
      {
        tool: "run_sql",
        think: "What did the unrecovered ones cost us?",
        title: "Involuntary churn",
        chart: "none",
        sql: `SELECT count(*) AS subscriptions_lost,
       round(-sum(m.delta_cents) / 100.0) AS mrr_lost
FROM mrr_movements m
JOIN subscriptions s ON s.id = m.subscription_id
WHERE m.kind = 'churn' AND s.cancel_reason = 'payment_failed'`,
      },
    ],
    answer: (r) => {
      const attempts = rowsOf(r[0]).reduce((s, x) => s + num(x.failed_attempts), 0);
      const out = rowsOf(r[1]);
      const rec = out.find((x) => x.outcome === "recovered on retry");
      const lost = out.find((x) => String(x.outcome).startsWith("not recovered"));
      const retrying = out.find((x) => x.outcome === "still retrying");
      const failedInvoices = out.reduce((s, x) => s + num(x.invoices), 0);
      const churn = rowsOf(r[2])[0];
      const settled = num(rec?.invoices) + num(lost?.invoices);
      return [
        `**We recovered ${num(rec?.invoices)} of ${settled} failed renewal payments (${pct(settled ? (100 * num(rec?.invoices)) / settled : 0)})**, worth ${usd(num(rec?.amount))}, on average ${num(rec?.avg_days_to_recover)} days after the first failure.`,
        ``,
        `- ${failedInvoices} card invoices failed at least once, across ${attempts} failed attempts in total.`,
        `- **${num(lost?.invoices)} were never paid** and the subscription was canceled for payment_failed${retrying ? `; ${num(retrying.invoices)} are still being retried` : ""}.`,
        `- Involuntary churn has cost ${usd(num(churn?.mrr_lost))} of MRR across ${num(churn?.subscriptions_lost)} subscriptions: the cheapest churn to win back, with card updaters and retry timing.`,
      ].join("\n");
    },
  },
  {
    id: "enterprise",
    question: "How is the Enterprise plan doing since it launched?",
    keywords: ["enterprise", "launch", "launched", "sales"],
    steps: () => [
      {
        tool: "run_sql",
        think: "Enterprise launched in September 2025. Its MRR and customer count each month since:",
        title: "Enterprise MRR by month",
        chart: "line",
        sql: `SELECT to_char(month, 'YYYY-MM') AS month,
       round(sum(mrr_cents) / 100.0) AS enterprise_mrr,
       count(*) FILTER (WHERE mrr_cents > 0) AS customers
FROM customer_mrr_monthly
WHERE plan = 'enterprise'
GROUP BY month
ORDER BY month`,
      },
      {
        tool: "run_sql",
        think: "Did those customers come from sales, or from Scale customers upgrading?",
        title: "Where Enterprise customers came from",
        chart: "bar",
        sql: `SELECT COALESCE('upgraded from ' || plan_before, 'new customer (sales-led)') AS source,
       count(*) AS customers,
       round(sum(delta_cents) / 100.0) AS mrr_added
FROM mrr_movements
WHERE plan_after = 'enterprise' AND plan_before IS DISTINCT FROM 'enterprise'
GROUP BY 1
ORDER BY customers DESC`,
      },
      {
        tool: "run_sql",
        think: "How does an Enterprise account compare with the self-serve plans today?",
        title: "Revenue per customer by plan, today",
        chart: "bar",
        sql: `SELECT plan,
       count(DISTINCT customer_id) AS customers,
       round(sum(mrr_cents) / 100.0) AS mrr,
       round(sum(mrr_cents) / 100.0 / count(DISTINCT customer_id)) AS mrr_per_customer
FROM subscriptions
WHERE status IN ('active', 'past_due')
GROUP BY plan
ORDER BY mrr_per_customer DESC`,
      },
    ],
    answer: (r) => {
      const months = rowsOf(r[0]);
      const last = months[months.length - 1];
      const src = rowsOf(r[1]);
      const plans = rowsOf(r[2]);
      const ent = plans.find((x) => x.plan === "enterprise");
      const totalMrr = plans.reduce((s, x) => s + num(x.mrr), 0);
      const selfServe = plans.filter((x) => x.plan !== "enterprise");
      const ssArpa = selfServe.reduce((s, x) => s + num(x.mrr), 0) / Math.max(1, selfServe.reduce((s, x) => s + num(x.customers), 0));
      return [
        `**Enterprise reached ${usd(num(ent?.mrr ?? last?.enterprise_mrr))} of MRR from ${num(ent?.customers ?? last?.customers)} customers**, ${totalMrr ? pct((100 * num(ent?.mrr)) / totalMrr) : "–"} of all MRR, ${months.length} months after its first customer.`,
        ``,
        ...src.map((x) => `- **${String(x.source)}:** ${customers(num(x.customers))}, ${usd(num(x.mrr_added))} of MRR when they joined.`),
        ent ? `- An Enterprise account pays ${usd(num(ent.mrr_per_customer))} a month on average, against ${usd(ssArpa)} across the self-serve plans.` : null,
      ]
        .filter((l) => l !== null)
        .join("\n");
    },
  },
];

export const SUGGESTED = PLANS.map((p) => p.question);

function match(question: string): Plan | null {
  const q = question.toLowerCase().trim();
  const exact = PLANS.find((p) => p.question.toLowerCase() === q);
  if (exact) return exact;
  const words = new Set(q.split(/[^a-z0-9]+/).filter(Boolean));
  let best: { p: Plan; score: number } | null = null;
  for (const p of PLANS) {
    const score = p.keywords.filter((k) => words.has(k)).length;
    if (score > (best?.score ?? 0)) best = { p, score };
  }
  return best && best.score >= 2 ? best.p : null;
}

export async function runOffline(question: string, emit: Emit, ctx: Ctx): Promise<{ steps: number; matched: string | null }> {
  const plan = match(question);
  if (!plan) {
    emit({
      type: "answer",
      text: `I don't have a vetted query for that question. Here is what I can answer, each with live SQL you can inspect:\n\n${SUGGESTED.map((s) => `- ${s}`).join("\n")}`,
    });
    return { steps: 0, matched: null };
  }
  const results: QueryResult[] = [];
  let steps = 0;
  for (const s of plan.steps(ctx)) {
    if (s.think) emit({ type: "thinking", text: s.think });
    await new Promise((r) => setTimeout(r, 350)); // pace the replay so the trace is readable
    steps++;
    if (s.tool === "run_sql") {
      const id = stepId();
      const t0 = Date.now();
      emit({ type: "step_start", id, tool: "run_sql", title: s.title, sql: s.sql, chart: s.chart });
      try {
        const result = await runSql(s.sql);
        results.push(result);
        emit({ type: "step_end", id, ok: true, result, ms: Date.now() - t0 });
      } catch (err) {
        emit({ type: "step_end", id, ok: false, error: (err as Error).message, ms: Date.now() - t0 });
        throw err;
      }
    } else {
      await executeTool(emit, s.tool, s.tool === "describe_table" ? { name: s.name } : {});
    }
  }
  emit({ type: "answer", text: plan.answer(results, ctx) });
  return { steps, matched: plan.question };
}
