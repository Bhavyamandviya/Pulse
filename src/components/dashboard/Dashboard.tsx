import Link from "next/link";
import { connection } from "next/server";
import { CohortHeatmap } from "@/components/charts/Cohorts";
import { LineChart } from "@/components/charts/LineChart";
import { MovementsPanel } from "@/components/charts/Movements";
import { Card, fmtDate, fmtInt, fmtMoney, fmtMonth, fmtPct, KIND_COLOR, Pill, PLAN_COLOR, Skeleton, Swatch } from "@/components/ui";
import { PLAN_LABEL, PLANS } from "@/lib/catalog";
import { churnByPlan, cohorts, dataRange, ingestStats, monthlyMrr, nrr12, priceChanges, topMovers } from "@/lib/metrics";
import { SetupNotice } from "./SetupNotice";

export async function Dashboard() {
  await connection();
  let range;
  try {
    range = await dataRange();
  } catch (err) {
    return <SetupNotice error={(err as Error).message} />;
  }
  if (!range.lastFullMonth || !range.currentMonth) return <SetupNotice empty />;

  const [months, planChurn, cohortRows, movers, ingest, nrr, changes] = await Promise.all([
    monthlyMrr(),
    churnByPlan(),
    cohorts(15),
    topMovers(30, 10),
    ingestStats(),
    nrr12(range.lastFullMonth),
    priceChanges(),
  ]);

  const cur = months[months.length - 1];
  const full = months.find((m) => m.month === range.lastFullMonth)!;
  const prevFull = months[months.indexOf(full) - 1];
  const logoChurn = (r?: typeof full) => (r && r.startCustomers ? r.churnedCustomers / r.startCustomers : null);
  const grossChurn = (r?: typeof full) => (r && r.startMrr ? -(r.churn + r.contraction) / r.startMrr : null);
  const quick = (r: typeof full) => (r.newMrr + r.expansion + r.reactivation) / Math.max(1, -(r.churn + r.contraction));
  const arpa = cur.endCustomers ? cur.endMrr / cur.endCustomers : 0;
  const prevArpa = full.endCustomers ? full.endMrr / full.endCustomers : 0;

  const x = months.map((m) => m.month);
  const recent = x.filter((m) => m <= range.lastFullMonth!).slice(-18);
  const planSeries = PLANS.map((p) => ({
    key: p,
    label: PLAN_LABEL[p],
    color: PLAN_COLOR[p],
    values: recent.map((m) => {
      const r = planChurn.find((c) => c.month === m && c.plan === p);
      return r && r.startCustomers ? r.churned / r.startCustomers : null;
    }),
  }));
  // One marker per month: price changes that land in the same month share a label.
  const byMonth = new Map<number, string[]>();
  for (const c of changes) {
    const index = x.indexOf(c.month);
    if (index >= 0) byMonth.set(index, [...(byMonth.get(index) ?? []), `${PLAN_LABEL[c.plan] ?? c.plan} ${c.interval}ly $${c.from}→$${c.to}`]);
  }
  const markers = [...byMonth].map(([index, labels]) => ({
    index,
    label: labels.length === 1 ? labels[0] : labels.map((l) => l.replace(/ (month|year)ly /, " ")).join(", "),
  }));

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Kpi label="MRR" value={fmtMoney(cur.endMrr, { compact: true })} delta={rel(cur.endMrr, full.endMrr)} good="up" note={`as of ${fmtDate(range.lastEventAt!)}`} />
        <Kpi label="Paying customers" value={fmtInt(cur.endCustomers)} delta={rel(cur.endCustomers, full.endCustomers)} good="up" note={`vs end of ${fmtMonth(full.month, true)}`} />
        <Kpi label="ARPA" value={fmtMoney(arpa)} delta={rel(arpa, prevArpa)} good="up" note="MRR per paying customer" />
        <Kpi
          label={`Logo churn, ${fmtMonth(full.month, true)}`}
          value={fmtPct(logoChurn(full))}
          delta={diff(logoChurn(full), logoChurn(prevFull))}
          good="down"
          note={`${full.churnedCustomers} of ${fmtInt(full.startCustomers)} customers`}
        />
        <Kpi
          label={`Gross MRR churn, ${fmtMonth(full.month, true)}`}
          value={fmtPct(grossChurn(full))}
          delta={diff(grossChurn(full), grossChurn(prevFull))}
          good="down"
          note={`quick ratio ${quick(full).toFixed(1)}`}
        />
        <Kpi label="Net revenue retention" value={fmtPct(nrr, 0)} note={`trailing 12 months to ${fmtMonth(full.month, true)}`} />
      </div>

      <div className="grid gap-4 xl:grid-cols-[1.55fr_1fr]">
        <Card title="Monthly recurring revenue" subtitle={`End-of-month MRR, ${fmtMonth(x[0])} to ${fmtMonth(cur.month)} (month to date)`}>
          <div className="px-4 pt-2 pb-3">
            <LineChart
              x={x}
              xFormat="month"
              series={[{ key: "mrr", label: "MRR", color: "var(--color-accent)", values: months.map((m) => m.endMrr) }]}
              kind="money"
              area
              height={260}
              markers={markers}
            />
          </div>
        </Card>
        <Card title="Logo churn by plan" subtitle="Customers lost in the month ÷ paying customers at the start of it">
          <div className="px-4 pt-2 pb-3">
            <LineChart x={recent} xFormat="month" series={planSeries} kind="pct" height={260} />
          </div>
        </Card>
      </div>

      <Card title="MRR movements" subtitle="Where each month's change in MRR came from">
        <div className="px-4 pt-2 pb-4">
          <MovementsPanel rows={months} initial={changes.length ? (x.find((m) => m > changes[0].month) ?? full.month) : full.month} />
        </div>
      </Card>

      <div className="grid gap-4 xl:grid-cols-[1.55fr_1fr]">
        <Card title="Cohort retention" subtitle="Customers grouped by the month of their first payment">
          <div className="px-4 pt-2 pb-4">
            <CohortHeatmap rows={cohortRows} />
          </div>
        </Card>
        <div className="space-y-4">
          <Card title="Top movers" subtitle="Largest MRR changes in the last 30 days of data">
            <ul className="divide-y divide-line px-4 pb-2">
              {movers.map((mv, i) => (
                <li key={i} className="flex items-center gap-3 py-2 text-sm">
                  <Swatch color={KIND_COLOR[mv.kind]} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-ink">{mv.company}</div>
                    <div className="text-xs text-faint">
                      <span className="capitalize">{mv.kind}</span> · {planMove(mv.planBefore, mv.planAfter)} · {fmtDate(mv.at)}
                    </div>
                  </div>
                  <div className="num text-right font-medium">{fmtMoney(mv.delta, { sign: true })}</div>
                </li>
              ))}
            </ul>
          </Card>
          <Card
            title="Webhook ingestion"
            right={
              <Link href="/events" className="text-xs text-accent hover:underline">
                All events →
              </Link>
            }
          >
            <div className="px-4 pb-3">
              <div className="mb-2 flex flex-wrap gap-2 text-xs">
                <Pill color="var(--color-accent)">{fmtInt(ingest.total)} events stored</Pill>
                {Object.entries(ingest.byStatus).map(([k, v]) => (
                  <Pill key={k}>
                    {fmtInt(v)} {k}
                  </Pill>
                ))}
              </div>
              <ul className="space-y-1 font-mono text-[11px]">
                {ingest.recent.slice(0, 5).map((e) => (
                  <li key={e.id} className="flex gap-2 text-muted">
                    <span className="truncate text-ink">{e.type}</span>
                    <span className="ml-auto shrink-0 text-faint">{e.id.slice(0, 16)}…</span>
                  </li>
                ))}
              </ul>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}

function planMove(a: string | null, b: string | null) {
  const n = (p: string | null) => (p ? (PLAN_LABEL[p] ?? p) : "none");
  if (a === b) return n(a);
  return `${n(a)} → ${n(b)}`;
}

const rel = (a: number, b: number) => (b ? { value: (a - b) / b, text: `${a >= b ? "+" : "−"}${Math.abs(((a - b) / b) * 100).toFixed(1)}%` } : undefined);
const diff = (a: number | null, b: number | null) =>
  a == null || b == null ? undefined : { value: a - b, text: `${a >= b ? "+" : "−"}${Math.abs((a - b) * 100).toFixed(1)} pts` };

function Kpi({
  label,
  value,
  delta,
  good,
  note,
}: {
  label: string;
  value: string;
  delta?: { value: number; text: string };
  good?: "up" | "down";
  note?: string;
}) {
  const positive = delta && delta.value !== 0 ? (delta.value > 0) === (good === "up") : null;
  const color = positive == null ? "var(--color-muted)" : positive ? "var(--color-ok)" : "var(--color-bad)";
  return (
    <div className="rounded-xl border border-line bg-panel/90 px-4 py-3">
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1 flex items-baseline gap-2">
        <span className="num text-2xl font-semibold tracking-tight">{value}</span>
        {delta && (
          <span className="num text-xs font-medium" style={{ color }}>
            {delta.value > 0 ? "▲" : delta.value < 0 ? "▼" : "•"} {delta.text}
          </span>
        )}
      </div>
      {note && <div className="mt-0.5 truncate text-[11px] text-faint">{note}</div>}
    </div>
  );
}

export function DashboardSkeleton() {
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-[92px]" />
        ))}
      </div>
      <div className="grid gap-4 xl:grid-cols-[1.55fr_1fr]">
        <Skeleton className="h-[330px]" />
        <Skeleton className="h-[330px]" />
      </div>
      <Skeleton className="h-[360px]" />
    </div>
  );
}
