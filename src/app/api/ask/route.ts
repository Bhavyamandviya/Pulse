import { connection } from "next/server";
import { z } from "zod";
import { claudeAvailable, MODEL, runClaude } from "@/lib/agent/claude";
import { runOffline, SUGGESTED } from "@/lib/agent/offline";
import type { AskEvent } from "@/lib/agent/types";
import { dataRange } from "@/lib/metrics";

export async function GET() {
  await connection();
  return Response.json({ claudeAvailable: claudeAvailable(), model: MODEL, suggested: SUGGESTED });
}

const Body = z.object({
  question: z.string().trim().min(5).max(500),
  engine: z.enum(["claude", "offline"]).optional(),
});

// Streams the agent's steps as NDJSON: one AskEvent per line.
export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Ask a question of 5 to 500 characters." }, { status: 400 });
  const engine = parsed.data.engine ?? (claudeAvailable() ? "claude" : "offline");
  if (engine === "claude" && !claudeAvailable()) {
    return Response.json({ error: "The Claude engine needs ANTHROPIC_API_KEY (or ant auth login + PULSE_ENGINE=claude). See .env.example." }, { status: 400 });
  }
  const question = parsed.data.question;
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const emit = (e: AskEvent) => {
        if (open) controller.enqueue(encoder.encode(JSON.stringify(e) + "\n"));
      };
      req.signal.addEventListener("abort", () => (open = false));
      const t0 = Date.now();
      try {
        const range = await dataRange();
        if (!range.lastFullMonth || !range.currentMonth) throw new Error("No billing data yet. Run npm run db:seed.");
        if (engine === "claude") {
          emit({ type: "start", engine, model: MODEL, question });
          const { usage, steps } = await runClaude(question, emit, { signal: req.signal, dataEnd: range.lastEventAt?.slice(0, 10) ?? null });
          emit({ type: "done", ms: Date.now() - t0, usage, steps });
        } else {
          emit({ type: "start", engine, question });
          const { steps } = await runOffline(question, emit, { lastFull: range.lastFullMonth, current: range.currentMonth });
          emit({ type: "done", ms: Date.now() - t0, steps });
        }
      } catch (err) {
        if (open) emit({ type: "error", message: (err as Error).message });
      } finally {
        if (open) controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" },
  });
}
