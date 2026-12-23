import type Anthropic from "@anthropic-ai/sdk";
import { AGENT_LIMITS } from "../db";
import { describeTable, listTables, resultAsText, runSql, SqlError } from "./sql";
import type { AgentTool, ChartHint, Emit } from "./types";

// The three agent tools, shared by the Claude engine and the offline engine: both emit the same
// step events, so the UI cannot tell (and does not care) which engine produced a run.

export const TOOL_DEFS: Anthropic.Beta.BetaTool[] = [
  {
    name: "list_tables",
    description: "List the tables and views you can query, with what each one holds and its row count. Call this first if you are unsure where data lives.",
    strict: true,
    input_schema: { type: "object", properties: {}, required: [], additionalProperties: false },
  },
  {
    name: "describe_table",
    description:
      "Describe one table or view: every column you can read, its Postgres type and a description of what it means (units, allowed values), plus three sample rows.",
    strict: true,
    input_schema: {
      type: "object",
      properties: { name: { type: "string", description: "Table or view name from list_tables" } },
      required: ["name"],
      additionalProperties: false,
    },
  },
  {
    name: "run_sql",
    description:
      `Run one read-only PostgreSQL query (SELECT or WITH ... SELECT) and get the result back. The user sees the SQL, the result table and a chart, so write clean, readable SQL with clear column aliases. ` +
      `Limits: ${AGENT_LIMITS.statementTimeoutMs / 1000}s statement timeout, ${AGENT_LIMITS.maxRows} rows. Aggregate in SQL rather than pulling raw rows. ` +
      `Money columns are integer cents: divide by 100 and round for dollars. Format months with to_char(month, 'YYYY-MM').`,
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string", description: "A short title for this query, shown above its result, e.g. 'Churned MRR by month'" },
        sql: { type: "string", description: "A single SELECT statement, no trailing semicolon" },
        chart: {
          type: "string",
          enum: ["auto", "line", "bar", "none"],
          description:
            "How to chart the result: line for a time series (first column a month or date), bar for a few categories (first column a label), none for lookups and wide tables, auto to let the UI decide.",
        },
      },
      required: ["title", "sql", "chart"],
      additionalProperties: false,
    },
  },
];

let seq = 0;
export const stepId = () => `s${Date.now().toString(36)}${(seq++).toString(36)}`;

export type ToolOutcome = { ok: boolean; text: string };

/** Run one tool call: emit step_start, do the work, emit step_end, return the text for the model. */
export async function executeTool(emit: Emit, tool: AgentTool, input: Record<string, unknown>, id = stepId()): Promise<ToolOutcome> {
  const t0 = Date.now();
  try {
    if (tool === "list_tables") {
      emit({ type: "step_start", id, tool, title: "List tables" });
      const tables = await listTables();
      emit({ type: "step_end", id, ok: true, summary: `${tables.length} tables and views`, ms: Date.now() - t0 });
      return {
        ok: true,
        text: tables
          .map((t) => `${t.name} (${t.kind}${t.rows != null ? `, ${t.rows.toLocaleString("en-US")} rows` : ""}): ${t.description ?? ""}`)
          .join("\n"),
      };
    }
    if (tool === "describe_table") {
      const name = String(input.name ?? "");
      emit({ type: "step_start", id, tool, title: `Describe ${name}` });
      const d = await describeTable(name);
      emit({ type: "step_end", id, ok: true, summary: `${d.columns.length} columns`, result: d.sample, ms: Date.now() - t0 });
      return {
        ok: true,
        text:
          `${d.name}: ${d.description ?? ""}\n` +
          d.columns.map((c) => `- ${c.name} ${c.type}${c.nullable ? "" : " not null"}${c.description ? `: ${c.description}` : ""}`).join("\n") +
          `\n\nSample rows:\n${resultAsText(d.sample, 3)}`,
      };
    }
    const sql = String(input.sql ?? "");
    const title = String(input.title ?? "Query");
    const chart = (["auto", "line", "bar", "none"].includes(String(input.chart)) ? input.chart : "auto") as ChartHint;
    emit({ type: "step_start", id, tool, title, sql, chart });
    const result = await runSql(sql);
    emit({ type: "step_end", id, ok: true, result, ms: Date.now() - t0 });
    return { ok: true, text: resultAsText(result) };
  } catch (err) {
    const message = err instanceof SqlError ? err.message : `Tool failed: ${(err as Error).message}`;
    emit({ type: "step_end", id, ok: false, error: message, ms: Date.now() - t0 });
    return { ok: false, text: message };
  }
}
