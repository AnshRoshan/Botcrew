import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { visibleHistoryText } from "./visible-history-text.ts";

const discovery = z.object({
  scope: z.literal("workspace"),
  q: z.string().trim().min(2).max(160),
  beforeId: z.string().uuid().optional(),
}).strict();
export function workspaceHistoryRequest(params: URLSearchParams) {
  const entries = [...params];
  // Do not silently let Object.fromEntries pick a winner for repeated selectors.
  return discovery.safeParse(new Set(entries.map(([key]) => key)).size === entries.length
    ? Object.fromEntries(entries) : null);
}
export const DISCOVERY_PAGE_SIZE = 64;
type Reader = { execute(query: SQL): PromiseLike<{ rows: Record<string, unknown>[] }> };

/** Workspace read authority is shared by seats and teams, not a caller-selected
 * workspace. Read only ordinary visible messages; never inspect tools or attachments. */
export async function readWorkspaceHistory(reader: Reader, workspaceId: string, input: z.infer<typeof discovery>) {
  const subjects = sql`from messages m
    left join agents a on m.team_id is null and a.id=m.agent_id
      and a.workspace_id=m.workspace_id and a.deleted_at is null
    left join teams t on m.agent_id is null and t.id=m.team_id and t.workspace_id=m.workspace_id`;
  const eligible = sql`m.workspace_id=${workspaceId} and (a.id is not null or t.id is not null)
    and m.role in ('user','assistant') and m.kind in ('message','channel_post','channel_summary')`;
  // A missing, foreign or retired anchor gives an empty page, not a fallback to newest.
  const before = input.beforeId ? sql`and (m.created_at,m.id)<(
    select m.created_at,m.id ${subjects} where ${eligible} and m.id=${input.beforeId})` : sql``;
  const { rows } = await reader.execute(sql`with candidates as materialized (
    select m.id,m.created_at,m.content,m.role,coalesce(a.id,t.id) as subject_id,
      case when a.id is not null then 'seat' else 'team' end as kind,
      left(coalesce(a.name,t.name),100) as subject_name
    ${subjects} where ${eligible} ${before}
    order by m.created_at desc,m.id desc limit ${DISCOVERY_PAGE_SIZE + 1}
  ), visible as materialized (
    select m.id,m.created_at,m.role,m.subject_id,m.kind,m.subject_name,${visibleHistoryText} as body
    from candidates m
  ), hits as (
    select *,strpos(lower(body),lower(${input.q}::text)) as pos from visible
  ) select id,created_at as "createdAt",kind,subject_id as "subjectId",subject_name as "subjectName",role,
      case when pos>0 then substring(body from greatest(pos-55,1) for ${Math.max(190, input.q.length + 90)}) end as snippet
    from hits order by created_at desc,id desc`);
  const page = rows.slice(0, DISCOVERY_PAGE_SIZE);
  return { scope: "workspace" as const, matches: page.filter(row => typeof row.snippet === "string"),
    scanned: page.length, next: rows.length > DISCOVERY_PAGE_SIZE ? page.at(-1)?.id ?? null : null };
}
