import { sql } from "drizzle-orm";

// Some providers embedded folded reasoning in historical assistant content. Do not
// turn those notes into snippets or reveal them through the exact-record endpoint.
// With malformed/nested tags, prefer omitting text to exposing an internal note.
export const visibleHistoryText=sql`case
  when m.role <> 'assistant' or m.content !~* '<[[:space:]]*/?[[:space:]]*think' then m.content
  when regexp_replace(m.content,'</?think>','','gi') ~* '<[[:space:]]*/?[[:space:]]*think' then ''
  when m.content ~* '<think>.*</think>'
    and m.content !~* '(<think>.*<think>|</think>.*</think>|</think>.*<think>)'
    then regexp_replace(m.content,'<think>.*</think>','','is')
  else '' end`;
