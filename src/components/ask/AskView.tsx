"use client";

import { useEffect, useRef, useState } from "react";
import type { AskEvent, ChartHint, QueryResult } from "@/lib/agent/types";
import { AutoChart, planChart } from "../charts/AutoChart";
import { cx, Pill } from "../ui";
import { Markdown, ResultTable, SqlBlock } from "./parts";

type Step = {
  kind: "step";
  id: string;
  tool: string;
  title: string;
  sql?: string;
  chart?: ChartHint;
  status: "running" | "ok" | "error";
  result?: QueryResult;
  error?: string;
  summary?: string;
  ms?: number;
};
type Item = { kind: "thinking"; text: string } | Step;
type Run = {
  id: number;
  question: string;
  engine?: "claude" | "offline";
  model?: string;
  items: Item[];
  answer?: string;
  status: "running" | "done" | "error";
  error?: string;
  done?: Extract<AskEvent, { type: "done" }>;
};

type Info = { claudeAvailable: boolean; model: string; suggested: string[] };

function reduce(run: Run, e: AskEvent): Run {
  switch (e.type) {
    case "start":
      return { ...run, engine: e.engine, model: e.model };
    case "thinking":
      return { ...run, items: [...run.items, { kind: "thinking", text: e.text }] };
    case "step_start":
      return { ...run, items: [...run.items, { kind: "step", id: e.id, tool: e.tool, title: e.title, sql: e.sql, chart: e.chart, status: "running" }] };
    case "step_end":
      return {
        ...run,
        items: run.items.map((it) =>
          it.kind === "step" && it.id === e.id ? { ...it, status: e.ok ? "ok" : "error", result: e.result, error: e.error, summary: e.summary, ms: e.ms } : it,
        ),
      };
    case "answer":
      return { ...run, answer: e.text };
    case "done":
      return { ...run, status: "done", done: e };
    case "error":
      return { ...run, status: "error", error: e.message };
  }
}

export function AskView() {
  const [info, setInfo] = useState<Info | null>(null);
  const [engine, setEngine] = useState<"claude" | "offline">("offline");
  const [q, setQ] = useState("");
  const [runs, setRuns] = useState<Run[]>([]);
  const abort = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const busy = runs.some((r) => r.status === "running");

  useEffect(() => {
    fetch("/api/ask")
      .then((r) => r.json())
      .then((d: Info) => {
        setInfo(d);
        if (d.claudeAvailable) setEngine("claude");
      })
      .catch(() => setInfo({ claudeAvailable: false, model: "", suggested: [] }));
  }, []);

  async function ask(question: string) {
    if (!question.trim() || busy) return;
    const id = Date.now();
    setRuns((rs) => [...rs, { id, question, items: [], status: "running" }]);
    setQ("");
    const update = (f: (r: Run) => Run) => setRuns((rs) => rs.map((r) => (r.id === id ? f(r) : r)));
    const ctrl = new AbortController();
    abort.current = ctrl;
    try {
      const res = await fetch("/api/ask", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question, engine }),
        signal: ctrl.signal,
      });
      if (!res.ok || !res.body) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) if (line.trim()) update((r) => reduce(r, JSON.parse(line) as AskEvent));
      }
      update((r) => (r.status === "running" ? { ...r, status: "done" } : r));
    } catch (err) {
      const aborted = (err as Error).name === "AbortError";
      update((r) => ({ ...r, status: "error", error: aborted ? "Stopped." : (err as Error).message }));
    }
  }

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [runs.length]);

  return (
    <div className="mx-auto w-full max-w-[1100px]">
      <div className="mb-5">
        <h1 className="text-xl font-semibold tracking-tight">Ask the data</h1>
        <p className="mt-1 text-sm text-muted">
          An agent answers revenue questions by exploring the schema and running read-only SQL. Every query it runs is shown with its result and a chart.
        </p>
      </div>

      <div className="space-y-6">
        {runs.map((r) => (
          <RunView key={r.id} run={r} />
        ))}
      </div>
      <div ref={bottom} />

      <div className={cx("mt-6 rounded-2xl border border-line-strong bg-panel/95 p-3 shadow-2xl backdrop-blur", runs.length === 0 && "mt-2")}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            ask(q);
          }}
          className="flex items-center gap-2"
        >
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={engine === "claude" ? "Ask anything about MRR, churn, cohorts, plans, customers…" : "Pick a suggested question, or type one of them"}
            className="min-w-0 flex-1 rounded-lg border border-line bg-bg/60 px-3 py-2 text-sm outline-none placeholder:text-faint focus:border-accent/60"
          />
          {busy ? (
            <button type="button" onClick={() => abort.current?.abort()} className="rounded-lg border border-line-strong px-4 py-2 text-sm text-muted hover:text-ink">
              Stop
            </button>
          ) : (
            <button type="submit" disabled={!q.trim()} className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-[#04201c] disabled:opacity-40">
              Ask
            </button>
          )}
        </form>
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          {(info?.suggested ?? []).map((s) => (
            <button
              key={s}
              disabled={busy}
              onClick={() => ask(s)}
              className="rounded-full border border-line px-2.5 py-1 text-xs text-muted transition-colors hover:border-accent/50 hover:text-ink disabled:opacity-40"
            >
              {s}
            </button>
          ))}
        </div>
        <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-line pt-2.5 text-xs text-faint">
          <span>Engine</span>
          <div className="inline-flex rounded-lg border border-line p-0.5">
            {(["offline", "claude"] as const).map((k) => (
              <button
                key={k}
                disabled={k === "claude" && !info?.claudeAvailable}
                onClick={() => setEngine(k)}
                className={cx("rounded-md px-2.5 py-0.5 transition-colors disabled:cursor-not-allowed disabled:opacity-40", engine === k ? "bg-white/[0.08] text-ink" : "text-muted hover:text-ink")}
                title={k === "claude" && !info?.claudeAvailable ? "Set ANTHROPIC_API_KEY to enable" : undefined}
              >
                {k === "offline" ? "Offline (vetted SQL)" : `Claude${info?.model ? ` · ${info.model}` : ""}`}
              </button>
            ))}
          </div>
          <span>
            {engine === "offline"
              ? "Real queries on the live data through the read-only role; the analysis plan for each suggested question is written in advance."
              : "Claude plans the analysis and writes every query itself."}
          </span>
        </div>
      </div>
    </div>
  );
}

function RunView({ run }: { run: Run }) {
  const steps = run.items.filter((i): i is Step => i.kind === "step");
  const queries = steps.filter((s) => s.tool === "run_sql").length;
  return (
    <article className="fade-up rounded-2xl border border-line bg-panel/80">
      <header className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3.5">
        <h2 className="text-[15px] font-medium text-ink">{run.question}</h2>
        <div className="ml-auto flex items-center gap-2">
          {run.engine && <Pill color={run.engine === "claude" ? "var(--color-violet)" : undefined}>{run.engine === "claude" ? run.model : "offline"}</Pill>}
          {run.status === "running" && <Pill color="var(--color-accent)">running</Pill>}
        </div>
      </header>
      <div className="space-y-3 px-5 py-4">
        {run.items.map((it, i) =>
          it.kind === "thinking" ? (
            <p key={i} className="fade-up border-l-2 border-line-strong pl-3 text-[13px] leading-relaxed text-muted italic">
              {it.text.length > 600 ? `${it.text.slice(0, 600)}…` : it.text}
            </p>
          ) : (
            <StepView key={it.id} step={it} index={steps.indexOf(it) + 1} />
          ),
        )}
        {run.status === "running" && !run.answer && <div className="shimmer h-10 rounded-lg" />}
        {run.answer && (
          <div className="fade-up rounded-xl border border-accent/25 bg-accent/[0.04] px-4 py-3">
            <div className="mb-1 text-[11px] font-medium tracking-wide text-accent uppercase">Answer</div>
            <Markdown text={run.answer} />
          </div>
        )}
        {run.error && <div className="rounded-lg border border-bad/30 bg-bad/[0.06] px-3 py-2 text-sm text-bad">{run.error}</div>}
        {run.done && (
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-faint">
            <span>
              {queries} quer{queries === 1 ? "y" : "ies"}, {steps.length} tool call{steps.length === 1 ? "" : "s"}
            </span>
            <span>{(run.done.ms / 1000).toFixed(1)} s</span>
            {run.done.usage && (
              <span>
                {run.done.usage.inputTokens.toLocaleString("en-US")} in / {run.done.usage.outputTokens.toLocaleString("en-US")} out tokens · ${run.done.usage.costUsd.toFixed(3)}
              </span>
            )}
          </div>
        )}
      </div>
    </article>
  );
}

const TOOL_LABEL: Record<string, string> = { list_tables: "list_tables", describe_table: "describe_table", run_sql: "run_sql" };

function StepView({ step, index }: { step: Step; index: number }) {
  const [tab, setTab] = useState<"chart" | "table">("chart");
  const [open, setOpen] = useState(step.tool === "run_sql");
  const hasChart = step.result && step.tool === "run_sql" && planChart(step.result, step.chart ?? "auto");
  const view = hasChart ? tab : "table";
  return (
    <div className="fade-up overflow-hidden rounded-xl border border-line bg-panel-2/50">
      <button onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left">
        <span className="num flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-white/[0.06] text-[11px] text-muted">{index}</span>
        <span className="font-mono text-[11px] text-accent">{TOOL_LABEL[step.tool] ?? step.tool}</span>
        <span className="truncate text-sm text-ink">{step.title}</span>
        <span className="ml-auto flex shrink-0 items-center gap-2 text-[11px] text-faint">
          {step.status === "running" && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />}
          {step.status === "error" && <span className="text-bad">error</span>}
          {step.summary && <span>{step.summary}</span>}
          {step.result && step.tool === "run_sql" && <span>{step.result.rowCount} rows</span>}
          {step.ms != null && <span>{step.ms} ms</span>}
          <span className={cx("transition-transform", open && "rotate-90")}>›</span>
        </span>
      </button>
      {open && (
        <div className="space-y-3 border-t border-line px-3.5 py-3">
          {step.sql && <SqlBlock sql={step.sql} />}
          {step.error && <div className="rounded-lg border border-bad/30 bg-bad/[0.06] px-3 py-2 font-mono text-xs text-bad">{step.error}</div>}
          {step.result && (
            <div>
              {hasChart && (
                <div className="mb-2 inline-flex rounded-lg border border-line p-0.5 text-xs">
                  {(["chart", "table"] as const).map((k) => (
                    <button key={k} onClick={() => setTab(k)} className={cx("rounded-md px-2.5 py-0.5 capitalize", view === k ? "bg-white/[0.08] text-ink" : "text-muted hover:text-ink")}>
                      {k}
                    </button>
                  ))}
                </div>
              )}
              {view === "chart" ? <AutoChart result={step.result} hint={step.chart ?? "auto"} /> : <ResultTable result={step.result} />}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
