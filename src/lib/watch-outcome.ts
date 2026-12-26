/** Treat recording failures as storage failures, never as failed website observations. */
import type { Pool, PoolClient } from "pg";
import { attentionDecision, evaluateCondition, watchDedupeKey, watchFailure } from "./goals.ts";
import { backoffMs } from "./jobs.ts";

export type WatchClaim = { id: string; workspaceId: string; subjectId: string | null; attempts: number; workerId: string };
export type WatchSnapshot = { id: string; url: string; condition: string; comparator: string; lastHash: string | null;
  lastCheckedAt: Date | null; failStreak: number };
export type WatchOutcome = { ok: true; observation: string; fetchedUrl: string } | { ok: false; error: string };
type PauseNotice = { title: string; body: string; url: string };

const owner = `id=$1 AND workspace_id=$2 AND subject_id IS NOT DISTINCT FROM $3::uuid AND kind='watch_check'
  AND status='RUNNING' AND attempts=$4 AND worker_id=$5
  AND COALESCE(subject_id::text, lower(payload->>'watchId'))=$6
  AND (payload->>'watchId' IS NULL OR lower(payload->>'watchId')=$6)`;
const args = (claim: WatchClaim, id: string) => [claim.id, claim.workspaceId, claim.subjectId, claim.attempts, claim.workerId, id];

/** Sample the database clock after obtaining the job lock, including when waiting on another worker. */
export async function watchMayObserve(pool: Pick<Pool, "query">, claim: WatchClaim, id: string): Promise<boolean> {
  const result = await pool.query(`WITH locked AS MATERIALIZED (SELECT lease_until FROM public.jobs WHERE ${owner} FOR UPDATE)
    SELECT 1 FROM locked WHERE lease_until > clock_timestamp()`, args(claim, id));
  return result.rowCount === 1;
}

/** A local persistence error cannot add a strike or schedule another fetch, including after a lost COMMIT ack. */
export async function retireUnconfirmedWatch(pool: Pick<Pool, "query">, claim: WatchClaim, id: string): Promise<void> {
  await pool.query(`WITH locked AS MATERIALIZED (SELECT id,lease_until FROM public.jobs WHERE ${owner} FOR UPDATE)
    UPDATE public.jobs j SET status='FAILED', lease_until=NULL, updated_at=clock_timestamp(),
      last_error='Watch result could not be confirmed; no automatic retry.'
    FROM locked WHERE j.id=locked.id AND locked.lease_until > clock_timestamp()`, args(claim, id));
}

type Item = { kind: "watch_change" | "system"; severity: "attention" | "urgent"; title: string;
  body: string; evidence: Record<string, string>; key: string };

/** Called inside the locked watch transaction. Human updates to this attention row serialize too. */
async function recordItem(tx: PoolClient, space: string, item: Item, recurred: boolean): Promise<boolean> {
  const vals = [space,item.kind,item.key,item.severity,item.title,item.body,JSON.stringify(item.evidence)];
  const added = await tx.query(`INSERT INTO public.attention_items
    (workspace_id,kind,dedupe_key,severity,title,body,evidence) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)
    ON CONFLICT (workspace_id,kind,dedupe_key) DO NOTHING RETURNING id`, vals);
  if (added.rowCount === 1) return true;
  const key = [space,item.kind,item.key];
  const {rows} = await tx.query<{status:string}>(`SELECT status FROM public.attention_items
    WHERE workspace_id=$1 AND kind=$2 AND dedupe_key=$3 FOR UPDATE`, key);
  if (!rows[0]) throw new Error("Watch attention item no longer exists.");
  if (attentionDecision(rows[0], recurred) === "reopen") {
    await tx.query(`UPDATE public.attention_items SET status='open', resolved_at=NULL, last_seen_at=clock_timestamp(),
      severity=$4,title=$5,body=$6,evidence=$7::jsonb WHERE workspace_id=$1 AND kind=$2 AND dedupe_key=$3`, vals);
    return true;
  }
  await tx.query(`UPDATE public.attention_items SET last_seen_at=clock_timestamp()
    WHERE workspace_id=$1 AND kind=$2 AND dedupe_key=$3`,key);
  return false;
}

/** Acquire job then watch; publish state, alert, event and terminal status as one commit. */
export async function persistWatchOutcome(pool: Pick<Pool, "connect">, claim: WatchClaim, snapshot: WatchSnapshot,
  result: WatchOutcome): Promise<PauseNotice | null> {
  const tx = await pool.connect();
  let releaseError: Error | undefined;
  try {
    await tx.query("BEGIN");
    const claimArgs = args(claim,snapshot.id);
    const locked = await tx.query(`SELECT id FROM public.jobs WHERE ${owner} FOR UPDATE`, claimArgs);
    if (!locked.rowCount) { await tx.query("ROLLBACK"); return null; }

    const watch = await tx.query<{title:string}>(`SELECT title FROM public.watches WHERE workspace_id=$1 AND id=$2
      AND enabled AND url=$3 AND condition=$4 AND comparator=$5 AND last_hash IS NOT DISTINCT FROM $6
      AND fail_streak=$7 AND date_trunc('milliseconds',last_checked_at) IS NOT DISTINCT FROM $8::timestamptz FOR UPDATE`,
      [claim.workspaceId,snapshot.id,snapshot.url,snapshot.condition,snapshot.comparator,snapshot.lastHash,snapshot.failStreak,snapshot.lastCheckedAt]);
    const finish = async (error: string | null) => (await tx.query(`UPDATE public.jobs SET status=$7,last_error=$8,
      lease_until=NULL,updated_at=clock_timestamp() WHERE ${owner} AND lease_until>clock_timestamp() RETURNING id`,
      [...claimArgs,error ? "FAILED" : "SUCCEEDED",error])).rowCount === 1;
    if (!watch.rows[0]) {
      const admitted = await finish("Watch changed, was disabled, or a newer result was recorded; discarded this observation.");
      await tx.query(admitted ? "COMMIT" : "ROLLBACK"); return null;
    }
    const title = watch.rows[0].title;
    const scope = [claim.workspaceId,snapshot.id];
    const event = (kind:string, detail:string) => tx.query(
      "INSERT INTO public.events (workspace_id,type,detail) VALUES ($1,$2,$3)",[claim.workspaceId,kind,detail]);
    let notice: PauseNotice | null = null;
    if (result.ok) {
      const { observation } = result;
      const { met,hash } = evaluateCondition(snapshot.condition,snapshot.comparator,observation,snapshot.lastHash);
      await tx.query(`UPDATE public.watches SET last_hash=$3,last_observation=$4,last_checked_at=clock_timestamp(),fail_streak=0,last_error=NULL
        WHERE workspace_id=$1 AND id=$2`,[...scope,hash,observation.slice(0,300)]);
      if (met) {
        const fresh = await recordItem(tx,claim.workspaceId,{
          kind:"watch_change",severity:"attention",title:`${title}: ${snapshot.condition==="changed"?"the page changed":`condition met (${snapshot.condition})`}`,
          body:observation.slice(0,300),key:watchDedupeKey(snapshot.id,snapshot.condition,hash),
          evidence:{watchId:snapshot.id,url:result.fetchedUrl,excerpt:observation.slice(0,200),jobId:claim.id},
        }, hash!==snapshot.lastHash);
        if (fresh) await event("watch.fired",`${title} (${snapshot.condition})`);
      }
    } else {
      const why = result.error.slice(0,300);
      const failure = watchFailure(snapshot.failStreak);
      const clock = (await tx.query<{now:Date}>("SELECT clock_timestamp() AS now")).rows[0].now;
      await tx.query(`UPDATE public.watches SET last_checked_at=$3,last_error=$4,fail_streak=$5,next_check_at=$6,enabled=$7
        WHERE workspace_id=$1 AND id=$2`,[...scope,clock,why,failure.streak,failure.pause?null:new Date(clock.getTime()+backoffMs(failure.streak)),!failure.pause]);
      if (failure.message !== "none") {
        const paused = failure.message === "final";
        await recordItem(tx,claim.workspaceId,{kind:"system",severity:paused?"urgent":"attention",
          title:paused?`${title} is paused after ${failure.streak} failures`:`${title} is failing`,
          body:paused?`Last failure: ${why.slice(0,200)} Fix what it needs and switch it back on.`:
            `The watch failed for the first time since it last worked: ${why.slice(0,200)} It retries with backoff; three in a row pause it.`,
          key:paused?`${snapshot.id}:paused`:`${snapshot.id}:failure:${clock.toISOString().slice(0,10)}`,
          evidence:{watchId:snapshot.id,url:snapshot.url,error:why.slice(0,200),jobId:claim.id},
        },true);
        if (paused) {
          await event("watch.paused",`${title}: paused after ${failure.streak} failures`);
          notice = { title:`${title} paused`, body:`${failure.streak} failures in a row. Check the watch for details.`, url:"/" };
        }
      }
    }
    // A lease may expire while an attention row or trigger holds this transaction. Undo every write.
    if (!await finish(null)) { await tx.query("ROLLBACK"); return null; }
    await tx.query("COMMIT");
    return notice;
  } catch (error) {
    try { await tx.query("ROLLBACK"); } catch { releaseError = new Error("Watch transaction connection unavailable."); }
    throw error;
  } finally { tx.release(releaseError); }
}
