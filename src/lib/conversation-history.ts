import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { visibleHistoryText as visible } from "./visible-history-text.ts";

export const SCAN_SIZE=64, RECORD_CHUNK=8192;
const HANDOFF_COUNT=20, HANDOFF_CHARS=2000;
export const ARTIFACT_BYTES=64*1024;

// Never parse/stringify exported JSON: round-tripping changes large integers and decimals.
// Accept one complete JSON value (optionally wrapped in one standalone JSON Markdown fence).
function jsonText(text:string):string|null {
  const candidate=text.trim();
  const fenced=/^```json[ \t]*\r?\n([\s\S]*)\r?\n```$/i.exec(candidate);
  const json=fenced?fenced[1]:text;
  try { JSON.parse(json); return json; } catch { return null; }
}
function answerFiles(value:unknown) {
  // Do not rewrite invisible direction markers or literal control codes and silently
  // claim this is the original answer. Refuse either format for that record instead.
  // eslint-disable-next-line no-control-regex -- literal controls are not portable in these files
  if(typeof value!=="string"||!value.trim()||Buffer.byteLength(value,"utf8")>ARTIFACT_BYTES||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(value)) return null;
  return {markdown:value,json:jsonText(value)};
}
const uuid=z.string().uuid();
const search=z.object({kind:z.enum(["seat","team"]),subjectId:uuid,q:z.string().trim().min(2).max(160),beforeId:uuid.optional()}).strict();
const exact=z.object({kind:z.enum(["seat","team"]),subjectId:uuid,recordId:uuid,offset:z.coerce.number().int().min(0).max(1073741823).default(0)}).strict();
const handoff=z.object({kind:z.enum(["seat","team"]),subjectId:uuid,view:z.literal("handoff")}).strict();
const artifact=z.object({kind:z.enum(["seat","team"]),subjectId:uuid,view:z.literal("artifact"),recordId:uuid,format:z.enum(["markdown","json"])}).strict();
export function historyRequest(params: URLSearchParams) {
  return (params.get("view")==="artifact"?artifact:params.has("view")?handoff:params.has("recordId")?exact:search).safeParse(Object.fromEntries(params));
}
type Input=z.infer<typeof search>|z.infer<typeof exact>|z.infer<typeof handoff>|z.infer<typeof artifact>;
type Reader={execute(query:SQL):PromiseLike<{rows:Record<string,unknown>[]}>};
const kinds=sql`('message','provider_error','org_proposal','team_proposal','routine_proposal','approval_request','budget_stop','channel_lead','channel_memory','channel_opened','channel_post','channel_summary','channel_seat','channel_gap')`;

/** Only user-visible conversation kinds, never arbitrary metadata/attachments or a retired
 * seat. Every page revalidates its subject, cursor and row against the current workspace. */
export async function readConversation(reader: Reader,workspaceId:string,input: Input) {
  const subject=input.kind==="seat"?sql`m.agent_id=${input.subjectId} and m.team_id is null`:sql`m.team_id=${input.subjectId} and m.agent_id is null`;
  const owner=input.kind==="seat"?sql`exists(select 1 from agents s where s.id=${input.subjectId} and s.workspace_id=${workspaceId} and s.deleted_at is null)`:sql`exists(select 1 from teams t where t.id=${input.subjectId} and t.workspace_id=${workspaceId})`;
  const scope=sql`m.workspace_id=${workspaceId} and ${subject} and ${owner}
    and m.role in ('user','assistant') and m.kind in ${kinds}`;
  const author=sql`case when m.role='user' then 'User' else coalesce(
    nullif(left(m.metadata->>'authoredByName',80),''),
    (select left(s.name,80) from agents s where s.id=m.agent_id and s.workspace_id=m.workspace_id),
    'Assistant') end`;
  if ("view" in input && input.view==="handoff") {
    // Reuse the exact search/read authorization and visible-answer projection. Select
    // the newest eligible rows before computing their text; never select attachments,
    // tools, provider metadata, names or IDs into the download.
    const {rows} = await reader.execute(sql`with recent as materialized (
      select m.id, m.created_at, m.role, m.content,
        (m.metadata->>'incomplete' = 'true' or m.metadata->>'truncated' = 'true' or m.metadata->>'observedAfterStop' = 'true') is true as partial
      from messages m where ${scope} and m.kind in ('message','channel_post','channel_summary')
      order by m.created_at desc,m.id desc limit ${HANDOFF_COUNT+1}
    ) select m.role,m.created_at as "createdAt",m.partial,
        left(${visible}, ${HANDOFF_CHARS+1}) as text
      from recent m order by m.created_at desc,m.id desc`);
    const earlier=rows.length>HANDOFF_COUNT;
    const entries=rows.slice(0,HANDOFF_COUNT).reverse().map(r=>{
      const chars=Array.from(String(r.text??""));
      // Keep newlines/tabs in literal text, but not terminal escapes, invisible
      // direction overrides, or other control characters in the portable file.
      const body=chars.slice(0,HANDOFF_CHARS).join("").replace(/\r\n?/g,"\n")
        // eslint-disable-next-line no-control-regex -- remove control codes from the portable text file
        .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "");
      const at=new Date(r.createdAt as string|Date).toISOString();
      return `${r.role==="user"?"User":"Assistant"} · ${at}${r.partial?" · partial reply":""}\n${body.trim()?body:"[No visible text]"}${chars.length>HANDOFF_CHARS?"\n[Message shortened after 2,000 characters]":""}`;
    });
    const note=["Recent conversation", "Messages only. Attachments, tool activity and approvals are not included.",
      ...(earlier?["Earlier messages are not included."]:[]), ...entries];
    return {kind:input.kind, subjectId:input.subjectId, handoff:entries.length?note.join("\n\n")+"\n":null};
  }
  if("recordId" in input){
    const download="view" in input;
    const offset=download?0:input.offset;
    // Select exactly one currently authorized row. Read neither attachments nor arbitrary
    // metadata into the result. Cap bytes before moving the full projection out of SQL.
    const {rows}=await reader.execute(sql`with selected as materialized (
      select m.id,m.created_at as "createdAt",${author} as author,${visible} as body,
        m.role='assistant' and m.kind='message'
        and (m.metadata->>'incomplete'='true' or m.metadata->>'truncated'='true' or m.metadata->>'stopped'='true' or m.metadata->>'observedAfterStop'='true') is not true as eligible
      from messages m where ${scope} and m.id=${input.recordId} limit 1
    ) select id,"createdAt",author,
        ${download?sql`null`:sql`substring(body from ${offset+1}::int for ${RECORD_CHUNK}::int)`} as text,
        char_length(body)>${offset+RECORD_CHUNK} as more,
        eligible and octet_length(body)>${ARTIFACT_BYTES} as oversized,
        case when eligible and octet_length(body)<=${ARTIFACT_BYTES} then body end as "fileText"
      from selected`);
    const r=rows[0], files=answerFiles(r?.fileText);
    if(download) return {kind:input.kind,subjectId:input.subjectId,recordId:input.recordId,format:input.format,artifact:files?.[input.format]??null};
    const formats=r?.oversized?"too-large":files?(files.json!==null?"markdown+json":"markdown"):null;
    return {record:r?{id:r.id,createdAt:r.createdAt,author:r.author,text:r.text,nextOffset:r.more?offset+RECORD_CHUNK:null,formats}:null};
  }
  // The server scans a fixed page, not all earlier messages in one request. Ask PostgreSQL
  // for the actual anchor tuple rather than reconstructing its timestamp in JavaScript.
  const before=input.beforeId?sql`and (m.created_at,m.id)<(select m.created_at,m.id from messages m where ${scope} and m.id=${input.beforeId})`:sql``;
  const {rows}=await reader.execute(sql`with candidates as materialized (
      select m.id,m.created_at,${author} as author,${visible} as content from messages m
      where ${scope} ${before} order by m.created_at desc,m.id desc limit ${SCAN_SIZE+1}
    ), hits as (select *,strpos(lower(content),lower(${input.q}::text)) as pos from candidates)
    select id,created_at as "createdAt",author,case when pos>0 then
      substring(content from greatest(pos-55,1) for ${Math.max(190, input.q.length+90)}) end as snippet
    from hits order by created_at desc,id desc`);
  const page=rows.slice(0,SCAN_SIZE);
  return {matches:page.filter(row=>typeof row.snippet==="string"),scanned:page.length,next:rows.length>SCAN_SIZE?page.at(-1)?.id??null:null};
}
