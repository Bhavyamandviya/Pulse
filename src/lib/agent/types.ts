// Events streamed from POST /api/ask to the UI, one JSON object per line (NDJSON).

export type ColumnType = "number" | "date" | "text" | "bool";
export type Column = { name: string; type: ColumnType };
export type Cell = string | number | boolean | null;

export type QueryResult = {
  columns: Column[];
  rows: Cell[][];
  rowCount: number;
  truncated: boolean;
  ms: number;
};

export type ChartHint = "auto" | "line" | "bar" | "none";

export type AgentTool = "list_tables" | "describe_table" | "run_sql";

export type AskEvent =
  | { type: "start"; engine: "claude" | "offline"; model?: string; question: string; matched?: string }
  | { type: "thinking"; text: string }
  | { type: "step_start"; id: string; tool: AgentTool; title: string; sql?: string; chart?: ChartHint }
  | {
      type: "step_end";
      id: string;
      ok: boolean;
      error?: string;
      summary?: string;
      result?: QueryResult;
      ms: number;
    }
  | { type: "answer"; text: string }
  | { type: "done"; ms: number; usage?: { inputTokens: number; outputTokens: number; costUsd: number }; steps: number }
  | { type: "error"; message: string };

export type Emit = (e: AskEvent) => void;
