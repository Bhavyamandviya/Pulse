import pg, { type PoolClient } from "pg";
import { AGENT_LIMITS, readonlyPool } from "../db";
import type { Column, ColumnType, Cell, QueryResult } from "./types";

// The agent's only door into the database. Four independent guards, outermost first:
//   1. a single SELECT / WITH statement (cheap lexical check, mostly for clear error messages),
//   2. wrapped as a subquery with LIMIT maxRows+1 (row cap; also makes a second statement a syntax error),
//   3. run inside BEGIN READ ONLY with SET LOCAL statement_timeout, always rolled back,
//   4. as the pulse_readonly role: SELECT-only grants, column-level grants that hide emails and
//      raw payloads, default_transaction_read_only and a role-level statement_timeout.
// (1)-(3) are convenience and defence in depth; (4) is the boundary that holds even if (1)-(3) had a bug.

export class SqlError extends Error {}

const NUMERIC = new Set([20, 21, 23, 700, 701, 1700, 26]);
const DATE = new Set([1082]);
const TIMESTAMP = new Set([1114, 1184]);
const BOOL = new Set([16]);

function typeOf(oid: number): ColumnType {
  if (NUMERIC.has(oid)) return "number";
  if (DATE.has(oid) || TIMESTAMP.has(oid)) return "date";
  if (BOOL.has(oid)) return "bool";
  return "text";
}

// Keep dates as the strings Postgres sent (no local-timezone Date objects); numbers as numbers.
const typeParser = {
  getTypeParser: (oid: number, format?: "text" | "binary") => {
    if (NUMERIC.has(oid)) return (v: string) => Number(v);
    if (DATE.has(oid)) return (v: string) => v;
    if (TIMESTAMP.has(oid)) return (v: string) => v.replace(" ", "T").replace(/\+00(:00)?$/, "Z");
    return pg.types.getTypeParser(oid, format);
  },
};

export function normalizeSql(sql: string): string {
  const clean = sql
    .trim()
    .replace(/;+\s*$/, "")
    .trim();
  const noComments = clean.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "").trim();
  if (!/^(with|select)\b/i.test(noComments)) throw new SqlError("Only a single SELECT (or WITH ... SELECT) statement is allowed.");
  if (noComments.replace(/'(?:[^']|'')*'/g, "''").includes(";")) throw new SqlError("Only one statement per call: remove the semicolons.");
  return clean;
}

const BUSY = "The database is busy right now. Please try again in a moment.";
const TOO_MANY_CONNECTIONS = "53300";
const MAX_BUSY_RETRIES = 5;
const MAX_LOST_RETRIES = 2; // both pooled connections can be dead after a freeze

/** The connection itself failed (closed by the server, reset, or silent), not the query. */
function connectionLost(err: unknown): boolean {
  const { code = "", message = "" } = (err ?? {}) as { code?: string; message?: string };
  return (
    /^(08|57P0)/.test(code) ||
    ["ECONNRESET", "EPIPE", "ETIMEDOUT"].includes(code) ||
    /connection terminated|query read timeout|connection error and is not queryable|client was closed/i.test(message)
  );
}

/**
 * Run read-only work on one pooled connection. Waits and retries while the role is at its
 * connection limit, and tries again on another connection if the current one turns out to be dead.
 * Everything here is read-only, so running it twice is safe.
 */
async function withReadonly<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  let busy = 0;
  let lost = 0;
  for (;;) {
    let client: PoolClient | undefined;
    let dead: Error | undefined;
    // The pool's own error listener is removed while a client is checked out.
    const onError = (err: Error) => (dead = err);
    try {
      client = await readonlyPool().connect();
      client.on("error", onError);
      return await work(client);
    } catch (err) {
      if (dead || connectionLost(err)) {
        dead ??= err as Error;
        if (++lost > MAX_LOST_RETRIES) throw new SqlError(BUSY);
      } else if (!client && (err as { code?: string }).code === TOO_MANY_CONNECTIONS) {
        if (++busy > MAX_BUSY_RETRIES) throw new SqlError(BUSY);
        await new Promise((r) => setTimeout(r, 150 * 2 ** (busy - 1) * (1 + Math.random())));
      } else if (!client && /timeout exceeded when trying to connect/.test((err as Error).message)) {
        throw new SqlError(BUSY); // every connection in this instance's pool stayed in use
      } else throw err;
    } finally {
      if (client) {
        client.release(dead); // an error makes the pool destroy the client instead of reusing it
        // Keep listening on a destroyed client: it can still emit while it closes.
        if (!dead) client.removeListener("error", onError);
      }
    }
  }
}

export async function runSql(sql: string): Promise<QueryResult> {
  const clean = normalizeSql(sql);
  return withReadonly((client) => runOn(client, clean));
}

async function runOn(client: PoolClient, clean: string): Promise<QueryResult> {
  const t0 = Date.now();
  let lost = false;
  try {
    await client.query("BEGIN READ ONLY");
    await client.query(`SET LOCAL statement_timeout = ${AGENT_LIMITS.statementTimeoutMs}`);
    const res = await client.query({
      text: `SELECT * FROM (\n${clean}\n) AS pulse_q LIMIT ${AGENT_LIMITS.maxRows + 1}`,
      rowMode: "array",
      types: typeParser,
    });
    const columns: Column[] = res.fields.map((f) => ({ name: f.name, type: typeOf(f.dataTypeID) }));
    const rows = (res.rows as Cell[][]).slice(0, AGENT_LIMITS.maxRows);
    return { columns, rows, rowCount: rows.length, truncated: res.rows.length > AGENT_LIMITS.maxRows, ms: Date.now() - t0 };
  } catch (err) {
    if (connectionLost(err)) {
      lost = true;
      throw err; // withReadonly retries it
    }
    const e = err as { message?: string; code?: string; hint?: string; position?: string };
    let msg = e.message ?? String(err);
    if (e.code === "57014") msg = `Query cancelled after ${AGENT_LIMITS.statementTimeoutMs / 1000}s statement timeout. Aggregate more, or filter to fewer rows.`;
    if (e.code === "42501") msg = `${msg} (the agent's role can only read the tables and columns listed by list_tables / describe_table)`;
    if (e.hint) msg += ` Hint: ${e.hint}`;
    throw new SqlError(msg);
  } finally {
    if (!lost) await client.query("ROLLBACK").catch(() => {});
  }
}

export type TableInfo = { name: string; kind: "table" | "view"; description: string | null; rows: number | null };

/** Tables and views the read-only role can see, with their comments and row counts. */
export async function listTables(): Promise<TableInfo[]> {
  return withReadonly(async (client) => {
    const { rows } = await client.query<{ name: string; kind: string; description: string | null }>(`
    SELECT c.relname AS name, CASE c.relkind WHEN 'v' THEN 'view' ELSE 'table' END AS kind, obj_description(c.oid, 'pg_class') AS description
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v') AND has_any_column_privilege(c.oid, 'SELECT')
    ORDER BY c.relkind, c.relname`);
    const tables: TableInfo[] = [];
    for (const r of rows) {
      let count: number | null = null;
      if (r.kind === "table") {
        const res = await client.query<{ n: string }>(`SELECT count(*) AS n FROM ${pg.escapeIdentifier(r.name)}`).catch((err) => {
          if (connectionLost(err)) throw err;
          return null;
        });
        count = res ? Number(res.rows[0].n) : null;
      }
      tables.push({ name: r.name, kind: r.kind as "table" | "view", description: r.description, rows: count });
    }
    return tables;
  });
}

export type ColumnInfo = { name: string; type: string; nullable: boolean; description: string | null };

/** Columns (only those the role may read) with types and comments, plus three sample rows. */
export async function describeTable(name: string): Promise<{ name: string; description: string | null; columns: ColumnInfo[]; sample: QueryResult }> {
  const { description, rows } = await withReadonly(async (client) => {
    const meta = await client.query<{ oid: number; description: string | null }>(
      `SELECT c.oid, obj_description(c.oid, 'pg_class') AS description
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = $1 AND c.relkind IN ('r', 'v') AND has_any_column_privilege(c.oid, 'SELECT')`,
      [name],
    );
    if (!meta.rowCount) throw new SqlError(`No table or view named "${name}" that you can read. Call list_tables to see the options.`);
    const { rows: columns } = await client.query<{ name: string; type: string; nullable: boolean; description: string | null }>(
      `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, NOT a.attnotnull AS nullable, col_description(a.attrelid, a.attnum) AS description
       FROM pg_attribute a
       WHERE a.attrelid = $1 AND a.attnum > 0 AND NOT a.attisdropped AND has_column_privilege(a.attrelid, a.attnum, 'SELECT')
       ORDER BY a.attnum`,
      [meta.rows[0].oid],
    );
    return { description: meta.rows[0].description, rows: columns };
  });
  const cols = rows.map((r) => pg.escapeIdentifier(r.name)).join(", ");
  const sample = await runSql(`SELECT ${cols} FROM ${pg.escapeIdentifier(name)} LIMIT 3`);
  return { name, description, columns: rows, sample };
}

/** Compact text rendering of a result for the model: header + up to `max` rows, tab-separated. */
export function resultAsText(r: QueryResult, max = 60): string {
  const head = r.columns.map((c) => c.name).join("\t");
  const body = r.rows
    .slice(0, max)
    .map((row) => row.map((v) => (v == null ? "NULL" : typeof v === "number" ? +v.toFixed(4) : String(v))).join("\t"))
    .join("\n");
  const notes: string[] = [`${r.rowCount} row${r.rowCount === 1 ? "" : "s"} in ${r.ms} ms`];
  if (r.rowCount > max) notes.push(`showing the first ${max}; the user sees up to ${AGENT_LIMITS.maxRows}`);
  if (r.truncated) notes.push(`result capped at ${AGENT_LIMITS.maxRows} rows: aggregate or filter`);
  return `${head}\n${body}\n(${notes.join("; ")})`;
}
