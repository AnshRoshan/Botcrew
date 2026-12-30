import { sql, type SQL } from "drizzle-orm";
import { outcomes, sampleLimit, type RecordedRun, type ReviewInput, type RunReview } from "./run-history-review.ts";

type Reader = { execute(q: SQL): PromiseLike<{ rows: Record<string, unknown>[] }> };
const bucket = sql`case r.status when 'COMPLETED' then 'completed' when 'FAILED' then 'failed'
  when 'CANCELLED' then 'cancelled' when 'TIMED_OUT' then 'timed_out' else 'unclassified' end`;
const timestamp = (column: SQL) => sql`to_char(${column} at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const numeric = (v: unknown) => {
  if (typeof v !== "string" || !/^(0|[1-9]\d*)$/.test(v)) throw Error("Expected an exact count.");
  return v;
};
function stamp(v: unknown) {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(v)) throw Error("Expected a UTC timestamp.");
  return v;
}
function record(row: Record<string, unknown>): RecordedRun {
  const outcome = outcomes.find(x => x === row.outcome);
  if (!outcome || typeof row.id !== "string" || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(row.id)) throw Error("Invalid run metadata.");
  return { id: row.id, completedAt: stamp(row.finished), outcome };
}

export async function readRunReview(tx: Reader, workspace: string, input: ReviewInput) {
  // Use absolute hours (7 * 24), not calendar days through a DST transition. Keep
  // PostgreSQL microseconds in both the WHERE and response; JS Dates round them off.
  const span = input.window === "24h" ? sql`interval '24 hours'` : sql`interval '168 hours'`;
  const bounds = sql`select transaction_timestamp() - ${span} as lo, transaction_timestamp() as hi`;
  const visible = sql`r.workspace_id = ${workspace}::uuid and r.summary not like 'Sample run:%'`;
  const dated = sql`r.completed_at >= b.lo and r.completed_at <= b.hi`;
  if (input.runId) {
    const { rows } = await tx.execute(sql`with b as (${bounds})
      select r.id, ${bucket} as outcome, ${timestamp(sql`r.completed_at`)} as finished
      from runs r cross join b where ${visible} and r.id = ${input.runId}::uuid and ${dated} limit 1`);
    return { source: rows.length ? record(rows[0]) : null };
  }
  const { rows } = await tx.execute(sql`with b as (${bounds}), candidates as (
    select r.id, r.completed_at, ${bucket} as outcome from runs r cross join b where ${visible} and ${dated}
  ), ranked as (
    select id, completed_at, outcome, count(*) over (partition by outcome)::text as total,
      row_number() over (partition by outcome order by completed_at desc, id desc) as rn from candidates
  ), undated as (
    select count(*)::text as excluded from runs r where ${visible} and r.completed_at is null
      and r.status in ('COMPLETED','FAILED','CANCELLED','TIMED_OUT','SKIPPED')
  )
    select ${timestamp(sql`b.lo`)} as since, ${timestamp(sql`b.hi`)} as through, u.excluded,
      f.id, f.outcome, f.total, ${timestamp(sql`f.completed_at`)} as finished
    from b cross join undated u left join ranked f on f.rn <= ${sampleLimit}
    order by f.outcome, f.rn`);
  if (!rows.length || rows.length > outcomes.length * sampleLimit) throw Error("Missing or oversized report.");
  const first = rows[0];
  const review: RunReview = {
    window: input.window, from: stamp(first.since), through: stamp(first.through), undated: numeric(first.excluded),
    groups: outcomes.map(outcome => ({ outcome, total: "0", recent: [] })),
  };
  for (const row of rows) {
    if (row.id === null) continue; // LEFT JOIN sentinel for zero dated rows.
    const run = record(row);
    const group = review.groups.find(x => x.outcome === run.outcome)!;
    if (group.recent.length === sampleLimit) throw Error("Oversized sample.");
    group.total = numeric(row.total);
    group.recent.push(run);
  }
  return { review };
}
