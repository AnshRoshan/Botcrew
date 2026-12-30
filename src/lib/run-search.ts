import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { RUN_SEARCH_PAGE_SIZE, RUN_SEARCH_TITLE_SIZE, runSearchStatuses } from "./run-search-record.ts";

const scope = z.literal("runs");
const uuid = z.string().uuid();
const search = z.object({ scope, q: z.string().trim().min(2).max(160), beforeId: uuid.optional() }).strict();
const exact = z.object({ scope, agentId: uuid, recordId: uuid }).strict();
type Input = z.infer<typeof search> | z.infer<typeof exact>;
type Reader = { execute(query: SQL): PromiseLike<{ rows: Record<string, unknown>[] }> };

export function runSearchRequest(params: URLSearchParams) {
  const entries = [...params];
  const unique = new Set(entries.map(([key]) => key)).size === entries.length;
  return (params.has("recordId") ? exact : search).safeParse(unique ? Object.fromEntries(entries) : null);
}

// Explicit transport projection, not an expandable run detail or a source of execution authority.
function record(row: Record<string, unknown>) {
  return { id: row.id, agentId: row.agentId, title: row.title, status: row.status, startedAt: row.startedAt, truncated: row.truncated };
}

/** Search only the recorded display title and recognized status; never read outputs,
 * inputs, summaries, steps, tool data, credentials, or arbitrary stored statuses.
 * A retired seat is outside this discovery collection; a mismatched workspace/seat
 * cannot nominate a record or a pagination anchor. */
export async function readRunSearch(reader: Reader, workspaceId: string, input: Input) {
  const subjects = sql`from runs r join agents a on a.id=r.agent_id and a.workspace_id=r.workspace_id and a.deleted_at is null`;
  const eligible = sql`r.workspace_id=${workspaceId}`;
  const status = sql`case when r.status in (${sql.join(runSearchStatuses.map(s => sql`${s}`), sql`,`)}) then r.status else 'UNCLASSIFIED' end`;
  const projection = sql`r.id,r.agent_id as "agentId",left(r.title,${RUN_SEARCH_TITLE_SIZE}) as title,
    ${status} as status,r.started_at as "startedAt",char_length(r.title)>${RUN_SEARCH_TITLE_SIZE} as truncated`;
  if ("recordId" in input) {
    const { rows } = await reader.execute(sql`select ${projection} ${subjects}
      where ${eligible} and r.agent_id=${input.agentId} and r.id=${input.recordId} limit 1`);
    return { scope: "runs" as const, record: rows[0] ? record(rows[0]) : null };
  }
  const before = input.beforeId ? sql`and (r.started_at,r.id)<(
    select r.started_at,r.id ${subjects} where ${eligible} and r.id=${input.beforeId})` : sql``;
  const { rows } = await reader.execute(sql`with candidates as materialized (
    select ${projection} ${subjects} where ${eligible} ${before}
    order by r.started_at desc,r.id desc limit ${RUN_SEARCH_PAGE_SIZE + 1}
  ) select *,strpos(lower(title),lower(${input.q}::text))>0
      or strpos(lower(status),lower(${input.q}::text))>0 as matched
    from candidates order by "startedAt" desc,id desc`);
  const page = rows.slice(0, RUN_SEARCH_PAGE_SIZE);
  return { scope: "runs" as const, matches: page.filter(row => row.matched === true).map(record),
    scanned: page.length, next: rows.length > RUN_SEARCH_PAGE_SIZE ? page.at(-1)?.id ?? null : null };
}
