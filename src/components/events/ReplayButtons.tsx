"use client";

import { useState } from "react";

type Out = { mode: string; status: number; body: Record<string, unknown>; ms: number };

export function ReplayButtons({ id }: { id: string }) {
  const [out, setOut] = useState<Out | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (mode: "replay" | "tamper") => {
    setBusy(true);
    try {
      const r = await fetch("/api/events/replay", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, mode }) });
      setOut({ mode, ...(await r.json()) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <div className="flex flex-wrap gap-2">
        <button disabled={busy} onClick={() => run("replay")} className="rounded-lg border border-line-strong px-3 py-1.5 text-xs text-ink hover:border-accent/60 disabled:opacity-50">
          Re-deliver (signed)
        </button>
        <button disabled={busy} onClick={() => run("tamper")} className="rounded-lg border border-line-strong px-3 py-1.5 text-xs text-ink hover:border-bad/60 disabled:opacity-50">
          Re-deliver with a tampered body
        </button>
      </div>
      {out && (
        <div className="mt-3 rounded-lg border border-line bg-[#080b0f] p-3 font-mono text-[11px]">
          <div className={out.status === 200 ? "text-ok" : "text-bad"}>
            HTTP {out.status} · {out.ms} ms
          </div>
          <pre className="mt-1 whitespace-pre-wrap text-muted">{JSON.stringify(out.body, null, 2)}</pre>
          <div className="mt-2 font-sans text-xs text-faint">
            {out.mode === "replay"
              ? out.body.duplicate
                ? "Same event id, so the insert hit ON CONFLICT DO NOTHING: nothing was applied twice."
                : "Processed."
              : "The signature covers the exact bytes, so one changed digit fails verification before anything touches the database."}
          </div>
        </div>
      )}
    </div>
  );
}
