"use client";

import { Fragment, type ReactNode, useState } from "react";
import type { QueryResult } from "@/lib/agent/types";

// ---------- SQL with light syntax highlighting ----------

const KW = new Set(
  (
    "select from where group by order having limit offset join left right inner outer full cross on as and or not in is null " +
    "case when then else end with distinct union all filter over partition window asc desc between like ilike exists lateral true false interval date"
  ).split(" "),
);

function highlight(sql: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(--[^\n]*)|('(?:[^']|'')*')|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][A-Za-z0-9_]*)(\s*\()?|([\s\S])/g;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(sql))) {
    if (m[1]) out.push(<span key={k++} className="cm">{m[1]}</span>);
    else if (m[2]) out.push(<span key={k++} className="str">{m[2]}</span>);
    else if (m[3]) out.push(<span key={k++} className="numl">{m[3]}</span>);
    else if (m[4]) {
      const w = m[4];
      if (m[5] && !KW.has(w.toLowerCase())) out.push(<span key={k++} className="fn">{w}</span>, m[5]);
      else if (KW.has(w.toLowerCase())) out.push(<span key={k++} className="kw">{w}</span>, m[5] ?? "");
      else out.push(w + (m[5] ?? ""));
    } else out.push(m[6]);
  }
  return out;
}

export function SqlBlock({ sql }: { sql: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="group relative">
      <pre className="sql max-h-72 overflow-auto rounded-lg border border-line bg-[#080b0f] p-3 font-mono text-[12px] leading-relaxed text-ink/90">
        {highlight(sql)}
      </pre>
      <button
        onClick={() => {
          navigator.clipboard?.writeText(sql);
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        }}
        className="absolute top-2 right-2 rounded-md border border-line bg-panel-2 px-2 py-0.5 text-[11px] text-muted opacity-0 transition-opacity group-hover:opacity-100 hover:text-ink"
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

// ---------- result table ----------

const unitOf = (name: string) => (/pct|percent|rate|ratio|share/i.test(name) ? "pct" : /mrr|revenue|amount|usd|price|arr/i.test(name) ? "money" : "number");

export function ResultTable({ result, maxHeight = 260 }: { result: QueryResult; maxHeight?: number }) {
  return (
    <div className="overflow-hidden rounded-lg border border-line">
      <div className="overflow-auto" style={{ maxHeight }}>
        <table className="num w-full text-[12px]">
          <thead className="sticky top-0 bg-panel-2">
            <tr>
              {result.columns.map((c) => (
                <th key={c.name} className={`border-b border-line px-3 py-1.5 font-medium whitespace-nowrap text-muted ${c.type === "number" ? "text-right" : "text-left"}`}>
                  {c.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {result.rows.map((row, i) => (
              <tr key={i} className="odd:bg-white/[0.015] hover:bg-white/[0.04]">
                {row.map((v, j) => {
                  const c = result.columns[j];
                  const unit = unitOf(c.name);
                  const text =
                    v == null ? "NULL" : typeof v === "number" ? (unit === "number" ? v.toLocaleString("en-US", { maximumFractionDigits: 2 }) : exact(v, unit)) : String(v);
                  return (
                    <td key={j} className={`px-3 py-1 whitespace-nowrap ${c.type === "number" ? "text-right" : ""} ${v == null ? "text-faint" : "text-ink/90"}`}>
                      {text}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex gap-3 border-t border-line bg-panel-2/60 px-3 py-1 text-[11px] text-faint">
        <span>
          {result.rowCount} row{result.rowCount === 1 ? "" : "s"}
        </span>
        <span>{result.ms} ms</span>
        {result.truncated && <span className="text-warn">capped at {result.rowCount} rows</span>}
      </div>
    </div>
  );
}

function exact(v: number, unit: string) {
  const s = Math.abs(v).toLocaleString("en-US", { maximumFractionDigits: 2 });
  return unit === "money" ? `${v < 0 ? "−" : ""}$${s}` : `${v < 0 ? "−" : ""}${s}%`;
}

// ---------- minimal markdown: paragraphs, bullets, numbered lists, **bold** ----------

function inline(s: string): ReactNode[] {
  return s.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) =>
    part.startsWith("**") && part.endsWith("**") ? (
      <strong key={i} className="font-semibold text-ink">
        {part.slice(2, -2)}
      </strong>
    ) : part.startsWith("`") && part.endsWith("`") ? (
      <code key={i} className="rounded bg-white/[0.06] px-1 font-mono text-[0.9em]">
        {part.slice(1, -1)}
      </code>
    ) : (
      <Fragment key={i}>{part}</Fragment>
    ),
  );
}

export function Markdown({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  const lines = text.split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*]\s+/, ""));
      blocks.push(
        <ul key={i} className="my-2 list-disc space-y-1 pl-5 marker:text-faint">
          {items.map((t, k) => (
            <li key={k}>{inline(t)}</li>
          ))}
        </ul>,
      );
    } else if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*\d+[.)]\s+/, ""));
      blocks.push(
        <ol key={i} className="my-2 list-decimal space-y-1 pl-5 marker:text-faint">
          {items.map((t, k) => (
            <li key={k}>{inline(t)}</li>
          ))}
        </ol>,
      );
    } else if (/^#{1,4}\s+/.test(line)) {
      blocks.push(
        <p key={i} className="mt-3 font-semibold text-ink">
          {inline(line.replace(/^#{1,4}\s+/, ""))}
        </p>,
      );
      i++;
    } else if (line.trim()) {
      blocks.push(
        <p key={i} className="my-2">
          {inline(line)}
        </p>,
      );
      i++;
    } else i++;
  }
  return <div className="text-[14px] leading-relaxed text-ink/90">{blocks}</div>;
}
