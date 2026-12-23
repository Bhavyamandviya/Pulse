"use client";

import { useState } from "react";
import type { CohortRow } from "@/lib/metrics";
import { cx, fmtMoney, fmtMonth } from "../ui";

/** Cohort retention heatmap: one hue (the accent), light-on-dark = more retained. */
export function CohortHeatmap({ rows }: { rows: CohortRow[] }) {
  const [mode, setMode] = useState<"logo" | "revenue">("logo");
  const [hover, setHover] = useState<{ c: string; o: number } | null>(null);
  const maxOffset = Math.max(0, ...rows.flatMap((r) => r.cells.map((c) => c.offset)));
  const offsets = Array.from({ length: Math.min(maxOffset, 12) + 1 }, (_, i) => i);

  const cellStyle = (v: number) => {
    // Revenue retention can exceed 100% (expansion); clamp the color, keep the number.
    const t = Math.max(0, Math.min(1, (v - 0.4) / 0.6));
    return {
      background: `color-mix(in oklab, var(--color-accent) ${Math.round(6 + t * t * 80)}%, #0c1015)`,
      color: t > 0.7 ? "#05201c" : "var(--color-ink)",
    };
  };

  return (
    <div>
      <div className="mb-3 flex items-center gap-2">
        <div className="inline-flex rounded-lg border border-line p-0.5 text-xs">
          {(["logo", "revenue"] as const).map((k) => (
            <button
              key={k}
              onClick={() => setMode(k)}
              className={cx("rounded-md px-2.5 py-1 transition-colors", mode === k ? "bg-white/[0.08] text-ink" : "text-muted hover:text-ink")}
            >
              {k === "logo" ? "Customers retained" : "Revenue retained (NRR)"}
            </button>
          ))}
        </div>
        <span className="ml-auto text-xs text-faint">Months since first payment</span>
      </div>
      <div className="overflow-x-auto">
        <table className="num w-full border-separate border-spacing-[2px] text-[11px]">
          <thead>
            <tr className="text-faint">
              <th className="pr-2 text-left font-normal">Cohort</th>
              <th className="pr-2 text-right font-normal">Size</th>
              {offsets.map((o) => (
                <th key={o} className="w-[6.5%] text-center font-normal">
                  {o}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.cohort}>
                <td className="pr-2 whitespace-nowrap text-muted">{fmtMonth(r.cohort, true)}</td>
                <td className="pr-2 text-right text-muted">{r.size}</td>
                {offsets.map((o) => {
                  const cell = r.cells.find((c) => c.offset === o);
                  if (!cell) return <td key={o} />;
                  const v = mode === "logo" ? cell.logo : cell.revenue;
                  const isHover = hover?.c === r.cohort && hover.o === o;
                  return (
                    <td
                      key={o}
                      className={cx("h-7 rounded-[3px] text-center", isHover && "outline outline-1 outline-white/60")}
                      style={cellStyle(v)}
                      onMouseEnter={() => setHover({ c: r.cohort, o })}
                      onMouseLeave={() => setHover(null)}
                      title={`${fmtMonth(r.cohort)} cohort, month ${o}: ${(v * 100).toFixed(1)}% ${mode === "logo" ? "of customers" : `of starting MRR (${fmtMoney(r.startMrr)})`}`}
                    >
                      {Math.round(v * 100)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-faint">
        {mode === "logo"
          ? "Share of each cohort still paying, by month since their first payment."
          : "Each cohort's MRR as a share of its first-month MRR. Above 100% means expansion outweighed churn."}
      </p>
    </div>
  );
}
