"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";

// Tiny charting kit: plain SVG, measured to the container so text never scales,
// a hover layer on every chart, and the mark specs from the dataviz guide
// (2px lines, 4px rounded data-ends, hairline grid, 2px surface gaps).

export const SURFACE = "#0c1015";
export const GRID = "var(--color-grid)";
export const AXIS_TEXT = "var(--color-faint)";

export function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

export function scale(d0: number, d1: number, r0: number, r1: number) {
  const k = d1 === d0 ? 0 : (r1 - r0) / (d1 - d0);
  return (v: number) => r0 + (v - d0) * k;
}

/** Round tick values covering [min, max]. */
export function niceTicks(min: number, max: number, count = 5): number[] {
  if (min === max) max = min + 1;
  const span = max - min;
  const step0 = span / count;
  const mag = Math.pow(10, Math.floor(Math.log10(step0)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count) ?? 10 * mag;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const out: number[] = [];
  for (let v = lo; v <= hi + step / 2; v += step) out.push(Math.round(v / step) * step);
  return out;
}

/** Compact axis label: 0 / 2,000 / 20K / 1.2M; money adds $; pct multiplies by 100. */
export function axisFmt(kind: "money" | "number" | "pct") {
  return (v: number) => {
    if (kind === "pct") return `${Math.round(v * 1000) / 10}%`;
    const a = Math.abs(v);
    const s = a >= 1e6 ? `${+(a / 1e6).toFixed(1)}M` : a >= 1e4 ? `${+(a / 1e3).toFixed(0)}K` : a.toLocaleString("en-US");
    return `${v < 0 ? "−" : ""}${kind === "money" ? "$" : ""}${s}`;
  };
}

/** Path for a vertical bar with 4px rounded data-end, square at the baseline. */
export function barPath(x: number, w: number, yBase: number, yEnd: number, r = 4) {
  const h = Math.abs(yBase - yEnd);
  const rr = Math.min(r, w / 2, h);
  if (yEnd <= yBase) {
    return `M${x},${yBase}V${yEnd + rr}Q${x},${yEnd} ${x + rr},${yEnd}H${x + w - rr}Q${x + w},${yEnd} ${x + w},${yEnd + rr}V${yBase}Z`;
  }
  return `M${x},${yBase}V${yEnd - rr}Q${x},${yEnd} ${x + rr},${yEnd}H${x + w - rr}Q${x + w},${yEnd} ${x + w},${yEnd - rr}V${yBase}Z`;
}

/** Horizontal bar, rounded at the right (data) end. */
export function hbarPath(xBase: number, xEnd: number, y: number, h: number, r = 4) {
  const w = Math.abs(xEnd - xBase);
  const rr = Math.min(r, h / 2, w);
  if (xEnd >= xBase) return `M${xBase},${y}H${xEnd - rr}Q${xEnd},${y} ${xEnd},${y + rr}V${y + h - rr}Q${xEnd},${y + h} ${xEnd - rr},${y + h}H${xBase}Z`;
  return `M${xBase},${y}H${xEnd + rr}Q${xEnd},${y} ${xEnd},${y + rr}V${y + h - rr}Q${xEnd},${y + h} ${xEnd + rr},${y + h}H${xBase}Z`;
}

export function Tooltip({ x, y, width, children }: { x: number; y: number; width: number; children: ReactNode }) {
  const left = x > width - 220 ? x - 12 : x + 12;
  return (
    <div
      className="pointer-events-none absolute z-20 min-w-40 rounded-lg border border-line-strong bg-panel-2/95 px-3 py-2 text-xs shadow-xl backdrop-blur"
      style={{ left, top: Math.max(0, y - 10), transform: x > width - 220 ? "translateX(-100%)" : undefined }}
    >
      {children}
    </div>
  );
}

export function TipRow({ color, label, value, line }: { color?: string; label: ReactNode; value: ReactNode; line?: boolean }) {
  return (
    <div className="flex items-center gap-2 py-0.5">
      {color && (line ? <span className="h-0.5 w-3 rounded-full" style={{ background: color }} /> : <span className="h-2 w-2 rounded-[2px]" style={{ background: color }} />)}
      <span className="text-muted">{label}</span>
      <span className="num ml-auto pl-4 font-medium text-ink">{value}</span>
    </div>
  );
}

export function Legend({ items }: { items: { label: string; color: string; line?: boolean }[] }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
      {items.map((i) => (
        <span key={i.label} className="inline-flex items-center gap-1.5">
          {i.line ? <span className="h-0.5 w-3 rounded-full" style={{ background: i.color }} /> : <span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: i.color }} />}
          {i.label}
        </span>
      ))}
    </div>
  );
}
