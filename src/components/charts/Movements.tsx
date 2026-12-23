"use client";

import { useState } from "react";
import type { MonthRow } from "@/lib/metrics";
import { fmtMoney, fmtMonth, KIND_COLOR } from "../ui";
import { AXIS_TEXT, GRID, Legend, TipRow, Tooltip, axisFmt, barPath, niceTicks, scale, useWidth } from "./kit";

const POS = [
  { key: "newMrr", label: "New", color: KIND_COLOR.new },
  { key: "expansion", label: "Expansion", color: KIND_COLOR.expansion },
  { key: "reactivation", label: "Reactivation", color: KIND_COLOR.reactivation },
] as const;
const NEG = [
  { key: "contraction", label: "Contraction", color: KIND_COLOR.contraction },
  { key: "churn", label: "Churn", color: KIND_COLOR.churn },
] as const;

/** Monthly MRR movements as diverging stacked columns, plus the bridge for the selected month. */
export function MovementsPanel({ rows, initial }: { rows: MonthRow[]; initial: string }) {
  const [selected, setSelected] = useState(initial);
  const sel = rows.find((r) => r.month === selected) ?? rows[rows.length - 1];
  return (
    <div className="grid gap-4 lg:grid-cols-[1.6fr_1fr]">
      <div>
        <div className="mb-2 flex items-center justify-between gap-3">
          <Legend items={[...POS, ...NEG].map((s) => ({ label: s.label, color: s.color }))} />
          <span className="text-xs text-faint">Click a month</span>
        </div>
        <MovementBars rows={rows} selected={sel?.month} onSelect={setSelected} />
      </div>
      {sel && <Bridge row={sel} />}
    </div>
  );
}

function MovementBars({ rows, selected, onSelect }: { rows: MonthRow[]; selected?: string; onSelect: (m: string) => void }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const height = 250;
  const m = { top: 10, right: 8, bottom: 26, left: 52 };
  const W = Math.max(width, 200);
  const up = rows.map((r) => r.newMrr + r.expansion + r.reactivation);
  const down = rows.map((r) => r.contraction + r.churn);
  const ticks = niceTicks(Math.min(0, ...down), Math.max(1, ...up), 5);
  const sy = scale(ticks[0], ticks[ticks.length - 1], height - m.bottom, m.top);
  const band = (W - m.left - m.right) / rows.length;
  const bw = Math.min(24, band * 0.62);
  const bx = (i: number) => m.left + i * band + (band - bw) / 2;
  const fmt = axisFmt("money");
  const every = Math.max(1, Math.ceil(rows.length / Math.floor((W - m.left) / 58)));

  return (
    <div ref={ref} className="relative" style={{ height }}>
      {width > 0 && (
        <svg width={W} height={height} className="block" onMouseLeave={() => setHover(null)}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={m.left} x2={W - m.right} y1={sy(t)} y2={sy(t)} stroke={t === 0 ? "var(--color-line-strong)" : GRID} strokeWidth={1} />
              <text x={m.left - 8} y={sy(t)} dy="0.32em" textAnchor="end" fontSize={11} fill={AXIS_TEXT} className="num">
                {fmt(t)}
              </text>
            </g>
          ))}
          {rows.map((r, i) => {
            const segs: { y0: number; y1: number; color: string; top: boolean }[] = [];
            let acc = 0;
            const pos = POS.map((s) => ({ v: r[s.key], color: s.color })).filter((s) => s.v > 0);
            pos.forEach((s, k) => {
              segs.push({ y0: acc, y1: acc + s.v, color: s.color, top: k === pos.length - 1 });
              acc += s.v;
            });
            acc = 0;
            const neg = NEG.map((s) => ({ v: r[s.key], color: s.color })).filter((s) => s.v < 0);
            neg.forEach((s, k) => {
              segs.push({ y0: acc, y1: acc + s.v, color: s.color, top: k === neg.length - 1 });
              acc += s.v;
            });
            const isSel = r.month === selected;
            return (
              <g key={r.month} opacity={selected && !isSel && hover !== i ? 0.7 : 1}>
                {segs.map((s, k) => {
                  // 2px surface gap between stacked segments: shrink each segment 1px at both inner joins.
                  const a = sy(s.y0);
                  const b = sy(s.y1);
                  const dir = b < a ? -1 : 1;
                  const base = s.y0 === 0 ? a : a + dir * 1;
                  const end = s.top ? b : b - dir * 1;
                  return s.top ? (
                    <path key={k} d={barPath(bx(i), bw, base, end)} fill={s.color} />
                  ) : (
                    <rect key={k} x={bx(i)} width={bw} y={Math.min(base, end)} height={Math.max(0, Math.abs(end - base))} fill={s.color} />
                  );
                })}
                <rect
                  x={m.left + i * band}
                  width={band}
                  y={m.top}
                  height={height - m.top - m.bottom}
                  fill="transparent"
                  className="cursor-pointer"
                  onMouseEnter={() => setHover(i)}
                  onClick={() => onSelect(r.month)}
                />
                {i % every === 0 && (
                  <text x={bx(i) + bw / 2} y={height - 8} textAnchor="middle" fontSize={11} fill={isSel ? "var(--color-ink)" : AXIS_TEXT}>
                    {fmtMonth(r.month, true)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      )}
      {hover != null && rows[hover] && (
        <Tooltip x={bx(hover) + bw} y={m.top} width={W}>
          <div className="mb-1 font-medium text-ink">{fmtMonth(rows[hover].month)}</div>
          {[...POS, ...NEG].map((s) => (
            <TipRow key={s.key} color={s.color} label={s.label} value={fmtMoney(rows[hover][s.key], { sign: true })} />
          ))}
          <div className="mt-1 border-t border-line pt-1">
            <TipRow label="Net new MRR" value={fmtMoney(up[hover] + down[hover], { sign: true })} />
          </div>
        </Tooltip>
      )}
    </div>
  );
}

/** Waterfall from start-of-month MRR to end-of-month MRR. */
function Bridge({ row }: { row: MonthRow }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const steps = [
    { label: "Start", value: row.startMrr, color: "var(--color-muted)", total: true },
    { label: "New", value: row.newMrr, color: KIND_COLOR.new },
    { label: "Expansion", value: row.expansion, color: KIND_COLOR.expansion },
    { label: "Reactivation", value: row.reactivation, color: KIND_COLOR.reactivation },
    { label: "Contraction", value: row.contraction, color: KIND_COLOR.contraction },
    { label: "Churn", value: row.churn, color: KIND_COLOR.churn },
    { label: "End", value: row.endMrr, color: "var(--color-accent)", total: true },
  ];
  let run = 0;
  const bars = steps.map((s) => {
    if (s.total) {
      run = s.value;
      return { ...s, from: 0, to: s.value };
    }
    const from = run;
    run += s.value;
    return { ...s, from, to: run };
  });
  const rowH = 30;
  const m = { left: 92, right: 70, top: 4 };
  const height = m.top + bars.length * rowH;
  const W = Math.max(width, 200);
  const lo = Math.min(...bars.map((b) => Math.min(b.from, b.to)));
  const hi = Math.max(...bars.map((b) => Math.max(b.from, b.to)));
  // Zoom the axis onto the moving part so small movements stay visible; totals are clipped (marked with a break).
  const floor = Math.max(0, lo - (hi - lo) * 0.6);
  const sx = scale(floor, hi, m.left, W - m.right);

  return (
    <div>
      <div className="mb-2 flex items-baseline justify-between">
        <div className="text-sm font-medium">{fmtMonth(row.month)} bridge</div>
        <div className="num text-xs text-muted">
          Net {fmtMoney(row.endMrr - row.startMrr, { sign: true })} ({row.startMrr ? (((row.endMrr - row.startMrr) / row.startMrr) * 100).toFixed(1) : "–"}%)
        </div>
      </div>
      <div ref={ref} className="relative" style={{ height }}>
        {width > 0 && (
          <svg width={W} height={height} className="block" onMouseLeave={() => setHover(null)}>
            {bars.map((b, i) => {
              const y = m.top + i * rowH + 6;
              const h = rowH - 12;
              const x0 = sx(Math.max(floor, Math.min(b.from, b.to)));
              const x1 = sx(Math.max(b.from, b.to));
              const w = Math.max(1.5, x1 - x0);
              return (
                <g key={b.label} onMouseEnter={() => setHover(i)}>
                  <rect x={0} y={m.top + i * rowH} width={W} height={rowH} fill={hover === i ? "rgb(255 255 255 / 0.03)" : "transparent"} />
                  <text x={m.left - 10} y={y + h / 2} dy="0.32em" textAnchor="end" fontSize={12} fill={b.total ? "var(--color-ink)" : "var(--color-muted)"}>
                    {b.label}
                  </text>
                  <rect x={x0} y={y} width={w} height={h} rx={b.total ? 0 : 3} fill={b.color} opacity={b.total ? 0.35 : 1} />
                  {b.total && floor > 0 && <path d={`M${m.left + 3},${y - 1}l-4,${h / 2 + 1}l4,${h / 2 + 1}`} stroke="#0c1015" strokeWidth={3} fill="none" />}
                  {i > 0 && (
                    <line x1={sx(bars[i - 1].to)} x2={sx(bars[i - 1].to)} y1={y - 12} y2={y} stroke="var(--color-line-strong)" strokeDasharray="2 2" />
                  )}
                  <text x={x1 + 8} y={y + h / 2} dy="0.32em" fontSize={12} fill="var(--color-ink)" className="num">
                    {b.total ? fmtMoney(b.value, { compact: true }) : fmtMoney(b.value, { sign: true, compact: true })}
                  </text>
                </g>
              );
            })}
          </svg>
        )}
      </div>
      <div className="mt-2 grid grid-cols-3 gap-2 text-xs">
        <Mini label="New customers" value={`${row.newCustomers}`} />
        <Mini label="Reactivated" value={`${row.reactivatedCustomers}`} />
        <Mini label="Churned" value={`${row.churnedCustomers}`} />
      </div>
    </div>
  );
}

function Mini({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-line bg-panel-2/60 px-2.5 py-1.5">
      <div className="text-faint">{label}</div>
      <div className="num text-sm font-medium text-ink">{value}</div>
    </div>
  );
}
