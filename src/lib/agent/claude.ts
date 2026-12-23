import Anthropic from "@anthropic-ai/sdk";
import { COMPANY } from "../catalog";
import { executeTool, stepId, TOOL_DEFS } from "./tools";
import type { AgentTool, Emit } from "./types";

// Claude engine: a manual tool-use loop on the Messages API (we host the tools: they talk to our
// database). Each tool call is streamed to the UI as it starts and finishes.

export const MODEL = process.env.PULSE_MODEL ?? "claude-opus-5-6";
const MAX_TURNS = 12;

// Claude Opus 5.6 list price, USD per million tokens, for the cost line under each answer.
const PRICE = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };

let client: Anthropic | null = null;
const getClient = () => (client ??= new Anthropic());

export function claudeAvailable() {
  return !!process.env.ANTHROPIC_API_KEY || !!process.env.ANTHROPIC_AUTH_TOKEN || process.env.PULSE_ENGINE === "claude";
}

function systemPrompt(dataEnd: string | null) {
  return [
    `You are the revenue analyst inside Pulse, answering questions about ${COMPANY.name}, ${COMPANY.blurb}. Its Stripe billing data (all synthetic) lives in Postgres, and you can query it read-only with your tools.`,
    `Tables and views: customers, prices, subscriptions, invoices, mrr_movements, stripe_events, and the views monthly_mrr (the monthly MRR bridge) and customer_mrr_monthly (each customer's MRR at the end of each month, for cohorts). Use describe_table when you need column meanings; the column comments are the data dictionary.`,
    dataEnd
      ? `The data runs to ${dataEnd}, so that month is partial: treat the month before it as the latest complete month, and read "this year", "last month" and similar relative to the data, not to today's date.`
      : "",
    `How to work: look before you leap (describe what you are unsure about), then answer with a few well-aimed queries, usually two to five. Each run_sql call is shown to the user with its title, SQL, result table and chart, so make every query worth showing: readable SQL, clear aliases, dollars rather than cents, and a sensible chart hint. If a query fails, read the error and fix it.`,
    `Explain causes, not just numbers: when asked why something moved, break it down (by plan, interval, channel, cancellation feedback, price changes) until the driver is clear.`,
    `Final answer: start with a one-sentence bottom line, then two to five short bullets with the key numbers. Every number must come from a query result you ran. Do not repeat the SQL. Plain text with light markdown (bold and bullets) only.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

type Usage = { inputTokens: number; outputTokens: number; costUsd: number };

export async function runClaude(question: string, emit: Emit, opts: { signal?: AbortSignal; dataEnd: string | null }): Promise<{ usage: Usage; steps: number }> {
  const usage: Usage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
  let steps = 0;
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: question }];

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const msg = await getClient().beta.messages.create(
      {
        model: MODEL,
        max_tokens: 16000,
        // Server-side fallback: if the model declines for policy reasons, the API retries on its default fallback model.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        thinking: { type: "adaptive", display: "summarized" },
        output_config: { effort: "medium" },
        system: [{ type: "text", text: systemPrompt(opts.dataEnd), cache_control: { type: "ephemeral" } }],
        tools: TOOL_DEFS,
        messages,
      },
      { signal: opts.signal },
    );

    const u = msg.usage;
    const cacheRead = u.cache_read_input_tokens ?? 0;
    const cacheWrite = u.cache_creation_input_tokens ?? 0;
    usage.inputTokens += u.input_tokens + cacheRead + cacheWrite;
    usage.outputTokens += u.output_tokens;
    usage.costUsd += (u.input_tokens * PRICE.input + cacheRead * PRICE.cacheRead + cacheWrite * PRICE.cacheWrite + u.output_tokens * PRICE.output) / 1e6;

    for (const b of msg.content) if (b.type === "thinking" && b.thinking.trim()) emit({ type: "thinking", text: b.thinking.trim() });

    if (msg.stop_reason === "refusal") throw new Error("The model declined this request.");
    if (msg.stop_reason === "max_tokens") throw new Error("The answer hit the output limit.");

    const calls = msg.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    const text = msg.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("\n")
      .trim();

    if (msg.stop_reason !== "tool_use" || calls.length === 0) {
      emit({ type: "answer", text: text || "(no answer)" });
      return { usage, steps };
    }
    if (text) emit({ type: "thinking", text });

    messages.push({ role: "assistant", content: msg.content });
    // Parallel calls run concurrently; all results go back in one user message.
    const results = await Promise.all(
      calls.map(async (call) => {
        steps++;
        const tool = call.name as AgentTool;
        const known = TOOL_DEFS.some((t) => t.name === tool);
        const out = known
          ? await executeTool(emit, tool, (call.input ?? {}) as Record<string, unknown>, stepId())
          : { ok: false, text: `Unknown tool ${call.name}` };
        return { type: "tool_result" as const, tool_use_id: call.id, content: out.text, is_error: !out.ok };
      }),
    );
    messages.push({ role: "user", content: results });
  }
  emit({ type: "answer", text: "I ran out of steps before reaching an answer. Try a narrower question." });
  return { usage, steps };
}
