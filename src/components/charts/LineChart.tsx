"use client";

import { useState } from "react";
import { fmtMoney, fmtMonth, fmtPct } from "../ui";
import { AXIS_TEXT, GRID, Legend, SURFACE, TipRow, Tooltip, axisFmt, niceTicks, scale, useWidth } from "./kit";

export type LineSeries = { key: string; label: string; color: string; values: (number | null)[] };
export type Marker = { index: number; label: string };

/**
 * Line (or single-series area) chart over an ordered x axis, with a crosshair tooltip.
 * Lines are named at their right end when there are few enough of them; otherwise a legend.
 */
export function LineChart({
  x,
  xFormat,
  xLabel = xFormat === "month" ? (m) => fmtMonth(m, true) : (s) => s,
  series,
  kind = "number",
  height = 240,
  area = false,
  markers = [],
  valueFmt,
  zeroBased = true,
  axis,
}: {
  x: string[];
  /** Serializable alternative to xLabel, for use from server components. */
  xFormat?: "month";
  xLabel?: (s: string) => string;
  series: LineSeries[];
  kind?: "money" | "number" | "pct";
  height?: number;
  area?: boolean;
  markers?: Marker[];
  valueFmt?: (v: number) => string;
  zeroBased?: boolean;
  axis?: (v: number) => string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const fmt = axis ?? axisFmt(kind);
  const vfmt = valueFmt ?? (kind === "money" ? (v: number) => fmtMoney(v) : kind === "pct" ? (v: number) => fmtPct(v) : fmt);

  const all = series.flatMap((s) => s.values.filter((v): v is number => v != null));
  const lo = zeroBased ? Math.min(0, ...all) : Math.min(...all);
  const hi = Math.max(...all, lo + 1e-9);
  const ticks = niceTicks(lo, hi, 4);
  const endLabels = series.length > 1 && series.length <= 4;
  const m = { top: 14, right: endLabels ? 74 : 16, bottom: 26, left: 52 };
  const W = Math.max(width, 200);
  const sx = scale(0, Math.max(x.length - 1, 1), m.left, W - m.right);
  const sy = scale(ticks[0], ticks[ticks.length - 1], height - m.bottom, m.top);
  const every = Math.max(1, Math.ceil(x.length / Math.max(2, Math.floor((W - m.left - m.right) / 64))));

  const path = (vals: (number | null)[]) => {
    let d = "";
    let pen = false;
    vals.forEach((v, i) => {
      if (v == null) {
        pen = false;
        return;
      }
      d += `${pen ? "L" : "M"}${sx(i).toFixed(1)},${sy(v).toFixed(1)}`;
      pen = true;
    });
    return d;
  };

  // End labels: place at the last value, then push apart so they never overlap.
  const ends = series
    .map((s) => {
      const i = s.values.findLastIndex((v) => v != null);
      return { s, y: i >= 0 ? sy(s.values[i]!) : 0, i };
    })
    .sort((a, b) => a.y - b.y);
  for (let k = 1; k < ends.length; k++) if (ends[k].y - ends[k - 1].y < 13) ends[k].y = ends[k - 1].y + 13;

  // Marker labels: flip to the left of their line near the right edge, and drop to the next row
  // when they would run into a label already placed. Width is estimated (11px text).
  const placed: { from: number; to: number; row: number }[] = [];
  const markerLabels = [...markers]
    .sort((a, b) => a.index - b.index)
    .map((mk) => {
      const w = mk.label.length * 6.2;
      const flip = sx(mk.index) + 6 + w > W && sx(mk.index) - 6 - w >= 0;
      const from = flip ? sx(mk.index) - 6 - w : sx(mk.index) + 6;
      let row = 0;
      while (placed.some((p) => p.row === row && from < p.to + 6 && from + w > p.from - 6)) row++;
      placed.push({ from, to: from + w, row });
      return { ...mk, flip, row };
    });

  return (
    <div className="relative">
      {series.length > 1 && !endLabels && (
        <div className="mb-2">
          <Legend items={series.map((s) => ({ label: s.label, color: s.color, line: true }))} />
        </div>
      )}
      <div ref={ref} className="relative" style={{ height }}>
        {width > 0 && (
          <svg
            width={W}
            height={height}
            className="block"
            onMouseMove={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              const i = Math.round(((e.clientX - r.left - m.left) / (W - m.left - m.right)) * (x.length - 1));
              setHover(i >= 0 && i < x.length ? i : null);
            }}
            onMouseLeave={() => setHover(null)}
          >
            {ticks.map((t) => (
              <g key={t}>
                <line x1={m.left} x2={W - m.right} y1={sy(t)} y2={sy(t)} stroke={GRID} strokeWidth={1} />
                <text x={m.left - 8} y={sy(t)} dy="0.32em" textAnchor="end" fontSize={11} fill={AXIS_TEXT} className="num">
                  {fmt(t)}
                </text>
              </g>
            ))}
            {x.map((v, i) =>
              i % every === 0 ? (
                <text
                  key={v}
                  x={sx(i)}
                  y={height - 8}
                  textAnchor={sx(i) > W - m.right - 22 ? "end" : sx(i) < m.left + 22 ? "start" : "middle"}
                  fontSize={11}
                  fill={AXIS_TEXT}
                >
                  {xLabel(v)}
                </text>
              ) : null,
            )}
            {markerLabels.map((mk) => (
              <g key={mk.index}>
                <line x1={sx(mk.index)} x2={sx(mk.index)} y1={m.top} y2={height - m.bottom} stroke="var(--color-muted)" strokeWidth={1.5} strokeDasharray="6 4" />
                <text x={sx(mk.index) + (mk.flip ? -6 : 6)} y={m.top + 9 + mk.row * 14} textAnchor={mk.flip ? "end" : "start"} fontSize={11} fill="var(--color-muted)">
                  {mk.label}
                </text>
              </g>
            ))}
            {area && series[0] && (
              <path
                d={`${path(series[0].values)}L${sx(series[0].values.findLastIndex((v) => v != null))},${sy(Math.max(0, ticks[0]))}L${sx(series[0].values.findIndex((v) => v != null))},${sy(Math.max(0, ticks[0]))}Z`}
                fill={series[0].color}
                opacity={0.1}
              />
            )}
            {series.map((s) => (
              <path key={s.key} d={path(s.values)} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            ))}
            {endLabels &&
              ends.map(({ s, y, i }) =>
                i >= 0 ? (
                  <g key={s.key}>
                    <circle cx={sx(i)} cy={sy(s.values[i]!)} r={4} fill={s.color} stroke={SURFACE} strokeWidth={2} />
                    <text x={W - m.right + 10} y={y} dy="0.32em" fontSize={11} fill="var(--color-muted)">
                      {s.label}
                    </text>
                  </g>
                ) : null,
              )}
            {hover != null && (
              <g>
                <line x1={sx(hover)} x2={sx(hover)} y1={m.top} y2={height - m.bottom} stroke="var(--color-line-strong)" strokeWidth={1} />
                {series.map((s) =>
                  s.values[hover] != null ? (
                    <circle key={s.key} cx={sx(hover)} cy={sy(s.values[hover]!)} r={4.5} fill={s.color} stroke={SURFACE} strokeWidth={2} />
                  ) : null,
                )}
              </g>
            )}
          </svg>
        )}
        {hover != null && (
          <Tooltip x={sx(hover)} y={m.top} width={W}>
            <div className="mb-1 font-medium text-ink">{xLabel(x[hover])}</div>
            {series.map((s) => (
              <TipRow key={s.key} color={s.color} line label={s.label} value={s.values[hover] == null ? "–" : vfmt(s.values[hover]!)} />
            ))}
          </Tooltip>
        )}
      </div>
    </div>
  );
}
