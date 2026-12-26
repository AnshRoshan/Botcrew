/** Disposable PostgreSQL only. Supply synthetic fetch outcomes; never run a consumer or send a notification. */
import assert from "node:assert/strict";
import type { Pool } from "pg";
import { persistWatchOutcome, retireUnconfirmedWatch, watchMayObserve, type WatchClaim, type WatchOutcome, type WatchSnapshot } from "../../src/lib/watch-outcome.ts";

export async function verifyWatchOutcomes(pool: Pool, space: string, id: string) {
  const database = (await pool.query("SELECT current_database() AS db")).rows[0].db;
  assert.ok(["arova_scheduler_queue_fixture","arova_watch_outcome_fixture"].includes(database));
  assert.equal(space,"ec000000-0000-4000-8000-000000000020");
  assert.equal(id,"ec000000-0000-4000-8000-000000000022");
  const url = "https://example.invalid";
  const watch = async () => (await pool.query<WatchSnapshot>(`SELECT id,url,condition,comparator,last_hash AS "lastHash",
    last_checked_at AS "lastCheckedAt",fail_streak AS "failStreak" FROM public.watches WHERE id=$1 AND workspace_id=$2`,[id,space])).rows[0];
  assert.equal((await watch()).url, url);
  await pool.query("UPDATE public.watches SET condition='contains',comparator='signal' WHERE id=$1 AND workspace_id=$2",[id,space]);
  const claim = async (): Promise<WatchClaim> => {
    const {rows} = await pool.query(`INSERT INTO public.jobs(workspace_id,kind,subject_id,payload,status,attempts,worker_id,lease_until)
      VALUES ($1,'watch_check',$2::uuid,jsonb_build_object('watchId',$2::uuid::text),'RUNNING',1,'watch-fixture',now()+interval '1 hour') RETURNING id`,[space,id]);
    return {id:rows[0].id,workspaceId:space,subjectId:id,workerId:"watch-fixture",attempts:1};
  };
  const signal:WatchOutcome = { ok:true,observation:"signal",fetchedUrl:url };
  const quiet:WatchOutcome = { ok:true,observation:"quiet",fetchedUrl:url };
  const error:WatchOutcome = { ok:false,error:"synthetic read failed" };
  const state = async (job:WatchClaim) => (await pool.query("SELECT status,last_error FROM public.jobs WHERE id=$1",[job.id])).rows[0];
  const run = async (result:WatchOutcome) => {
    const job = await claim();
    const notice = await persistWatchOutcome(pool,job,await watch(),result);
    assert.equal((await state(job)).status,"SUCCEEDED");
    return {job,notice};
  };
  const events = async (kind:string) => (await pool.query("SELECT count(*)::int AS n FROM public.events WHERE workspace_id=$1 AND type=$2",[space,kind])).rows[0].n;
  const items = async () => (await pool.query("SELECT id,status,resolved_at,evidence FROM public.attention_items WHERE workspace_id=$1 AND kind='watch_change'",[space])).rows;
  await run(signal);
  const first = (await items())[0]; assert.equal(await events("watch.fired"),1);
  for (const status of ["seen","snoozed","dismissed","resolved"]) {
    await pool.query("UPDATE public.attention_items SET status=$2,resolved_at=clock_timestamp() WHERE id=$1",[first.id,status]);
    await run(signal);
    assert.equal((await items())[0].status,status); assert.equal(await events("watch.fired"),1);
  }
  await run(quiet); const recurrence = await run(signal);
  const [reopened] = await items();
  assert.equal((await items()).length,1); assert.equal(reopened.id,first.id);
  assert.equal(reopened.status,"open"); assert.equal(reopened.resolved_at,null); assert.equal(reopened.evidence.jobId,recurrence.job.id);
  assert.equal(await events("watch.fired"),2); assert.equal((await watch()).failStreak,0);

  // Separate failures after recovery, including two terminal pauses; unique system keys do not
  // produce duplicate rows or turn the local ledger into a false additional strike.
  await run(error); await run(quiet);
  for (let i=0;i<2;i++) {
    const one=await run(error); assert.equal(one.notice,null); assert.equal((await watch()).failStreak,1);
    await run(error); const three=await run(error);
    assert.ok(three.notice); assert.equal((await watch()).failStreak,3);
    assert.equal(await persistWatchOutcome(pool,three.job,await watch(),error),null);
    await pool.query("UPDATE public.watches SET enabled=true,fail_streak=0 WHERE id=$1 AND workspace_id=$2",[id,space]);
  }
  assert.equal(await events("watch.paused"),2);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM public.attention_items WHERE workspace_id=$1 AND kind='system'",[space])).rows[0].n,2);

  const stale = await claim(), old = await watch();
  assert.equal(await watchMayObserve(pool,stale,id),true);
  assert.equal(await watchMayObserve(pool,{...stale,attempts:2},id),false);
  await persistWatchOutcome(pool,{...stale,subjectId:null},old,error);
  await persistWatchOutcome(pool,{...stale,workspaceId:"ec000000-0000-4000-8000-000000000021"},old,error);
  assert.deepEqual(await watch(),old); assert.equal((await state(stale)).status,"RUNNING");
  await pool.query("UPDATE public.watches SET enabled=false WHERE workspace_id=$1 AND id=$2",[space,id]);
  await persistWatchOutcome(pool,stale,old,signal); assert.equal((await state(stale)).status,"FAILED"); assert.deepEqual(await watch(),old);
  await pool.query("UPDATE public.watches SET enabled=true WHERE workspace_id=$1 AND id=$2",[space,id]);
  const overlapping = await claim(); const snapshot = await watch(); await run(signal);
  const latest = await watch(); await persistWatchOutcome(pool,overlapping,snapshot,error);
  assert.deepEqual(await watch(),latest); assert.equal((await state(overlapping)).status,"FAILED");

  // Real independent sessions: the publisher is blocked on the claim while it is cancelled.
  const race=await claim(), before=await watch(), blocker=await pool.connect();
  let pending:Promise<unknown>|undefined;
  try {
    await blocker.query("BEGIN"); await blocker.query("SELECT id FROM public.jobs WHERE id=$1 FOR UPDATE",[race.id]);
    pending=persistWatchOutcome(pool,race,before,error);
    let observed=false;
    for(let i=0;i<120;i++){
      await blocker.query("SELECT pg_stat_clear_snapshot()");
      const {rows}=await blocker.query(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
        AND wait_event_type='Lock' AND pid<>pg_backend_pid() AND query LIKE 'SELECT id FROM public.jobs WHERE id=$1%') AS waiting`);
      if(rows[0].waiting){observed=true;break;}
      await new Promise(r=>setTimeout(r,25));
    }
    assert.ok(observed,"publisher waiting on claim");
    await blocker.query("UPDATE public.jobs SET status='CANCELLED',lease_until=NULL WHERE id=$1",[race.id]);
    await blocker.query("COMMIT");
  } finally {await blocker.query("ROLLBACK").catch(()=>{});blocker.release();}
  await pending; assert.deepEqual(await watch(),before); assert.equal((await state(race)).status,"CANCELLED");
  const expired=await claim();
  await pool.query("UPDATE public.jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",[expired.id]);
  assert.equal(await watchMayObserve(pool,expired,id),false);
  await persistWatchOutcome(pool,expired,before,error); await retireUnconfirmedWatch(pool,expired,id);
  assert.deepEqual(await watch(),before); assert.equal((await state(expired)).status,"RUNNING");

  // Force a local event INSERT refusal after watch+attention writes in this disposable database.
  const rollbackJob=await claim();
  await pool.query(`ALTER TABLE public.events ADD CONSTRAINT fixture_watch_fire_refusal
    CHECK (workspace_id <> 'ec000000-0000-4000-8000-000000000020' OR type <> 'watch.fired') NOT VALID`);
  try {
    await assert.rejects(persistWatchOutcome(pool,rollbackJob,before,{ok:true,observation:"new signal",fetchedUrl:url}),/fixture_watch_fire_refusal/);
  } finally { await pool.query("ALTER TABLE public.events DROP CONSTRAINT fixture_watch_fire_refusal"); }
  assert.deepEqual(await watch(),before); assert.equal((await items()).length,1); assert.equal((await state(rollbackJob)).status,"RUNNING");
  await retireUnconfirmedWatch(pool,rollbackJob,id); assert.equal((await state(rollbackJob)).status,"FAILED");
  await retireUnconfirmedWatch(pool,recurrence.job,id); assert.equal((await state(recurrence.job)).status,"SUCCEEDED");
  console.log("PASS watch recurrence, acknowledgement, failure episodes, cancelled/expired claims and persistence rollback; no transport");
}
