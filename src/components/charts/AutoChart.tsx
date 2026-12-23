"use client";

import { useState } from "react";
import type { ChartHint, QueryResult } from "@/lib/agent/types";
import { fmtMonth } from "../ui";
import { AXIS_TEXT, GRID, Legend, TipRow, Tooltip, hbarPath, niceTicks, scale, useWidth } from "./kit";
import { LineChart } from "./LineChart";

// Picks a chart for an arbitrary query result. Rules, in order:
//   - x is the first column; any further leading text columns join into the label.
//   - y prefers money / percent columns, then the first numeric column; more series are added only
//     if they share the unit and scale (never a second axis).
//   - time-like x (dates, YYYY-MM) and 3+ rows -> line; a handful of labels -> horizontal bars.

const SERIES = ["#338ced", "#e76624", "#00a888"]; // validated categorical slots 1-3 (dark)
const MONEY = /mrr|revenue|amount|usd|price|arr|cents|_value/i;
const PCT = /pct|percent|rate|ratio|share/i;

type Unit = "money" | "pct" | "number";
const unitOf = (name: string): Unit => (PCT.test(name) ? "pct" : MONEY.test(name) ? "money" : "number");

export function fmtValue(v: number, unit: Unit) {
  const a = Math.abs(v);
  const n = a >= 1e6 ? `${+(a / 1e6).toFixed(2)}M` : a >= 1e4 ? `${+(a / 1e3).toFixed(1)}K` : a.toLocaleString("en-US", { maximumFractionDigits: 1 });
  if (unit === "money") return `${v < 0 ? "−" : ""}$${n}`;
  if (unit === "pct") return `${v < 0 ? "−" : ""}${n}%`;
  return `${v < 0 ? "−" : ""}${n}`;
}

export function planChart(r: QueryResult, hint: ChartHint) {
  if (hint === "none" || r.rowCount === 0 || r.columns.length < 2) return null;
  let labelCols = 0;
  while (labelCols < r.columns.length && r.columns[labelCols].type !== "number") labelCols++;
  if (labelCols === 0) labelCols = 1; // first column numeric (e.g. a year): treat as a label
  const numeric = r.columns.map((c, i) => ({ ...c, i })).filter((c, i) => i >= labelCols && c.type === "number");
  if (!numeric.length) return null;

  const max = (i: number) => Math.max(...r.rows.map((row) => Math.abs(Number(row[i]) || 0)), 1e-9);
  const primary = numeric.find((c) => unitOf(c.name) !== "number") ?? numeric[0];
  const unit = unitOf(primary.name);
  const ys = [primary, ...numeric.filter((c) => c !== primary && unitOf(c.name) === unit && max(c.i) / max(primary.i) < 4 && max(c.i) / max(primary.i) > 0.25)].slice(0, 3);

  const first = r.columns[0];
  const labels = r.rows.map((row) => row.slice(0, labelCols).map((v) => (v == null ? "–" : String(v))).join(" · "));
  const timeLike = labelCols === 1 && (first.type === "date" || labels.every((l) => /^\d{4}-\d{2}(-\d{2})?/.test(l)));
  const kind: "line" | "bar" | null =
    hint === "line" ? (r.rowCount >= 2 ? "line" : null) : hint === "bar" ? "bar" : timeLike && r.rowCount >= 3 ? "line" : r.rowCount <= 30 ? "bar" : null;
  if (!kind || (kind === "bar" && r.rowCount > 40)) return null;
  return { kind, labels, timeLike, ys, unit };
}

export function AutoChart({ result, hint }: { result: QueryResult; hint: ChartHint }) {
  const plan = planChart(result, hint);
  if (!plan) return null;
  const series = plan.ys.map((c, k) => ({
    key: c.name,
    label: c.name,
    color: SERIES[k],
    values: result.rows.map((row) => (row[c.i] == null ? null : Number(row[c.i]))),
  }));
  if (plan.kind === "line") {
    const short = (l: string) => (/^\d{4}-\d{2}$/.test(l) ? fmtMonth(l, true) : /^\d{4}-\d{2}-\d{2}/.test(l) ? l.slice(0, 10) : l);
    return (
      <LineChart
        x={plan.labels}
        xLabel={short}
        series={series}
        axis={(v) => fmtValue(v, plan.unit)}
        valueFmt={(v) => fmtValue(v, plan.unit)}
        height={220}
        area={series.length === 1}
        zeroBased
      />
    );
  }
  return <HBarChart labels={plan.labels} series={series} unit={plan.unit} />;
}

function HBarChart({ labels, series, unit }: { labels: string[]; series: { key: string; label: string; color: string; values: (number | null)[] }[]; unit: Unit }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const n = series.length;
  const barH = n === 1 ? 16 : 10;
  const rowH = n * barH + (n - 1) * 2 + 12;
  const m = { left: Math.min(200, Math.max(70, Math.max(...labels.map((l) => l.length)) * 6.4 + 12)), right: 64, top: 4, bottom: 22 };
  const height = m.top + labels.length * rowH + m.bottom;
  const W = Math.max(width, 240);
  const vals = series.flatMap((s) => s.values.filter((v): v is number => v != null));
  const ticks = niceTicks(Math.min(0, ...vals), Math.max(0, ...vals), 4);
  const sx = scale(ticks[0], ticks[ticks.length - 1], m.left, W - m.right);
  const clip = (l: string) => (l.length * 6.4 > m.left - 12 ? `${l.slice(0, Math.floor((m.left - 16) / 6.4))}…` : l);

  return (
    <div>
      {n > 1 && (
        <div className="mb-2">
          <Legend items={series.map((s) => ({ label: s.label, color: s.color }))} />
        </div>
      )}
      <div ref={ref} className="relative" style={{ height }}>
        {width > 0 && (
          <svg width={W} height={height} className="block" onMouseLeave={() => setHover(null)}>
            {ticks.map((t) => (
              <g key={t}>
                <line x1={sx(t)} x2={sx(t)} y1={m.top} y2={height - m.bottom} stroke={t === 0 ? "var(--color-line-strong)" : GRID} />
                <text x={sx(t)} y={height - 6} textAnchor="middle" fontSize={11} fill={AXIS_TEXT} className="num">
                  {fmtValue(t, unit)}
                </text>
              </g>
            ))}
            {labels.map((l, i) => {
              const y0 = m.top + i * rowH + 6;
              return (
                <g key={i} onMouseEnter={() => setHover(i)}>
                  <rect x={0} y={m.top + i * rowH} width={W} height={rowH} fill={hover === i ? "rgb(255 255 255 / 0.03)" : "transparent"} />
                  <text x={m.left - 10} y={y0 + (rowH - 12) / 2} dy="0.32em" textAnchor="end" fontSize={11.5} fill="var(--color-muted)">
                    {clip(l)}
                  </text>
                  {series.map((s, k) => {
                    const v = s.values[i];
                    if (v == null) return null;
                    const y = y0 + k * (barH + 2);
                    return (
                      <g key={s.key}>
                        <path d={hbarPath(sx(0), sx(v), y, barH)} fill={s.color} />
                        {n === 1 && (
                          <text x={v >= 0 ? sx(v) + 6 : sx(v) - 6} y={y + barH / 2} dy="0.32em" textAnchor={v >= 0 ? "start" : "end"} fontSize={11} fill="var(--color-ink)" className="num">
                            {fmtValue(v, unit)}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </g>
              );
            })}
          </svg>
        )}
        {hover != null && (
          <Tooltip x={W / 2} y={m.top + hover * rowH + rowH} width={W}>
            <div className="mb-1 font-medium text-ink">{labels[hover]}</div>
            {series.map((s) => (
              <TipRow key={s.key} color={s.color} label={s.label} value={s.values[hover] == null ? "–" : fmtValue(s.values[hover]!, unit)} />
            ))}
          </Tooltip>
        )}
      </div>
    </div>
  );
}
