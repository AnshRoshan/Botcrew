import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";

const scope = z.literal("team-memories");
const uuid = z.string().uuid();
const search = z.object({ scope, q: z.string().trim().min(2).max(160), beforeId: uuid.optional() }).strict();
const exact = z.object({ scope, teamId: uuid, recordId: uuid }).strict();
type Input = z.infer<typeof search> | z.infer<typeof exact>;
type Reader = { execute(query: SQL): PromiseLike<{ rows: Record<string, unknown>[] }> };
export const MEMORY_HISTORY_PAGE_SIZE = 64;
export const MEMORY_HISTORY_TEXT_SIZE = 8192;

export function teamMemoryHistoryRequest(params: URLSearchParams) {
  const entries = [...params];
  const value = new Set(entries.map(([key]) => key)).size === entries.length ? Object.fromEntries(entries) : null;
  return (params.has("recordId") ? exact : search).safeParse(value);
}

// Read the saved human-visible records, not the model's recall selection. A historical
// record may be superseded or outside its validity window; present those states explicitly.
export async function readTeamMemoryHistory(reader: Reader, workspaceId: string, input: Input) {
  const subjects = sql`from memories m join teams t on t.id=m.team_id and t.workspace_id=m.workspace_id`;
  const eligible = sql`m.workspace_id=${workspaceId} and m.kind in ('note','decision','glossary')`;
  const state = sql`case
    when exists(select 1 from memories successor where successor.workspace_id=m.workspace_id
      and successor.team_id=m.team_id and successor.supersedes=m.id) then 'superseded'
    when m.valid_from>now() then 'not-yet-valid'
    when m.valid_to<=now() then 'expired'
    else 'recorded' end`;
  if ("recordId" in input) {
    const { rows } = await reader.execute(sql`select m.id,m.team_id as "teamId",left(t.name,100) as "teamName",
      m.kind,m.created_at as "createdAt",${state} as state,
      left(m.text,${MEMORY_HISTORY_TEXT_SIZE}) as text,char_length(m.text)>${MEMORY_HISTORY_TEXT_SIZE} as truncated
      ${subjects} where ${eligible} and m.team_id=${input.teamId} and m.id=${input.recordId} limit 1`);
    return { scope: "team-memories" as const, record: rows[0] ?? null };
  }
  // Revalidate the cursor in the same eligible collection. Search only a bounded
  // page of bounded text prefixes. A zero-hit page can still have an older cursor.
  const before = input.beforeId ? sql`and (m.created_at,m.id)<(
    select m.created_at,m.id ${subjects} where ${eligible} and m.id=${input.beforeId})` : sql``;
  const { rows } = await reader.execute(sql`with candidates as materialized (
    select m.id,m.workspace_id,m.team_id, left(t.name,100) as team_name,m.kind,m.created_at,
      m.valid_from,m.valid_to,left(m.text,${MEMORY_HISTORY_TEXT_SIZE}) as body
    ${subjects} where ${eligible} ${before}
    order by m.created_at desc,m.id desc limit ${MEMORY_HISTORY_PAGE_SIZE + 1}
  ), hits as (
    select *,strpos(lower(body),lower(${input.q}::text)) as pos from candidates
  ) select m.id,m.team_id as "teamId",m.team_name as "teamName",m.kind,m.created_at as "createdAt",
      case when pos>0 then ${state} end as state,
      case when pos>0 then substring(body from greatest(pos-55,1) for ${Math.max(190, input.q.length + 90)}) end as snippet
    from hits m order by m.created_at desc,m.id desc`);
  const page = rows.slice(0, MEMORY_HISTORY_PAGE_SIZE);
  return { scope: "team-memories" as const, matches: page.filter(row => typeof row.snippet === "string"),
    scanned: page.length, next: rows.length > MEMORY_HISTORY_PAGE_SIZE ? page.at(-1)?.id ?? null : null };
}
