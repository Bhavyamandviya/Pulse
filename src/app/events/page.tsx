import { connection } from "next/server";
import { Suspense } from "react";
import { SetupNotice } from "@/components/dashboard/SetupNotice";
import { ReplayButtons } from "@/components/events/ReplayButtons";
import { Card, fmtInt, NavBar, Pill, Skeleton } from "@/components/ui";
import { db } from "@/lib/db";

export default function EventsPage() {
  return (
    <>
      <NavBar active="events" />
      <main className="mx-auto w-full max-w-[1440px] px-5 py-6">
        <div className="mb-5">
          <h1 className="text-xl font-semibold tracking-tight">Webhook ingestion</h1>
          <p className="mt-1 max-w-3xl text-sm text-muted">
            Every event reaches <code className="rounded bg-white/[0.06] px-1 font-mono text-[0.9em]">POST /api/webhooks/stripe</code>, is verified against the
            Stripe signing secret, stored verbatim under its event id, and applied in one transaction. The seed script uses this same path.
          </p>
        </div>
        <Suspense fallback={<Skeleton className="h-[600px]" />}>
          <Events />
        </Suspense>
      </main>
    </>
  );
}

const fmtTs = (d: Date) => d.toISOString().replace("T", " ").slice(0, 19);

async function Events() {
  await connection();
  let byType, recent;
  try {
    [byType, recent] = await Promise.all([
      db().stripeEvent.groupBy({ by: ["type", "status"], _count: { _all: true }, orderBy: { type: "asc" } }),
      db().stripeEvent.findMany({
        orderBy: [{ createdAt: "desc" }],
        take: 40,
        select: { id: true, type: true, status: true, createdAt: true, receivedAt: true, note: true, _count: { select: { movements: true } } },
      }),
    ]);
  } catch (err) {
    return <SetupNotice error={(err as Error).message} />;
  }
  if (!recent.length) return <SetupNotice empty />;
  const total = byType.reduce((s, r) => s + r._count._all, 0);
  const sample = recent.find((e) => e.type === "invoice.paid") ?? recent[0];

  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_1.7fr]">
      <div className="min-w-0 space-y-4">
        <Card title="Try it" subtitle={`Re-deliver ${sample.id} (${sample.type})`}>
          <div className="px-4 pb-4">
            <ReplayButtons id={sample.id} />
          </div>
        </Card>
        <Card title="Events by type" subtitle={`${fmtInt(total)} stored`}>
          <table className="num w-full text-sm">
            <tbody>
              {byType.map((r) => (
                <tr key={r.type + r.status} className="border-t border-line">
                  <td className="px-4 py-1.5 font-mono text-xs wrap-anywhere text-ink">{r.type}</td>
                  <td className="px-2 py-1.5">
                    <Pill color={r.status === "processed" ? "var(--color-ok)" : r.status === "failed" ? "var(--color-bad)" : undefined}>{r.status}</Pill>
                  </td>
                  <td className="px-4 py-1.5 text-right text-muted">{fmtInt(r._count._all)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>
      <Card className="min-w-0" title="Latest events" subtitle="By Stripe event time">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="text-faint">
              <tr>
                <th className="px-4 py-1.5 text-left font-normal">Event</th>
                <th className="px-2 py-1.5 text-left font-normal">Type</th>
                <th className="px-2 py-1.5 text-left font-normal">Created</th>
                <th className="px-2 py-1.5 text-left font-normal">Status</th>
                <th className="px-4 py-1.5 text-left font-normal">Effect</th>
              </tr>
            </thead>
            <tbody>
              {recent.map((e) => (
                <tr key={e.id} className="border-t border-line">
                  <td className="px-4 py-1.5 font-mono text-muted">{e.id}</td>
                  <td className="px-2 py-1.5 font-mono text-ink">{e.type}</td>
                  <td className="num px-2 py-1.5 whitespace-nowrap text-muted">{fmtTs(e.createdAt)}</td>
                  <td className="px-2 py-1.5">
                    <Pill color={e.status === "processed" ? "var(--color-ok)" : e.status === "failed" ? "var(--color-bad)" : undefined}>{e.status}</Pill>
                  </td>
                  <td className="px-4 py-1.5 text-faint">{e._count.movements ? "MRR movement" : (e.note ?? "")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
