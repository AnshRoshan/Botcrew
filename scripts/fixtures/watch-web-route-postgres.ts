/** Only called against the disposable QA database seeded by scheduler-queue-smoke (or its isolated equivalent). */
import assert from "node:assert/strict";
import type { Pool } from "pg";
import { admitWatchWebRoute } from "../../src/lib/watch-web-route.ts";
import { webReadRoute } from "../../src/lib/web-read-route.ts";

export async function verifyWatchRouteDisposition(pool: Pool, workspace: string, subject: string) {
  const database = (await pool.query("select current_database() as db")).rows[0].db;
  assert.ok(["arova_scheduler_queue_fixture", "arova_watch_route_fixture"].includes(database));
  assert.match(workspace, /^ec000000-0000-4000-8000-/);
  const q = (s: string, values: (string | number | null)[]) => pool.query(s, values);
  const snapshot = async () => (await pool.query("select to_jsonb(w) as row from public.watches w where id=$1 and workspace_id=$2", [subject, workspace])).rows[0].row;
  const before = await snapshot(); assert.equal(before.enabled, true);
  const row = (await pool.query(`update public.jobs set status='RUNNING',worker_id='fixture-web-read',attempts=1,lease_until=now()+interval '1 hour'
    where workspace_id=$1 and subject_id=$2 and kind='watch_check' and status='QUEUED' returning id`, [workspace, subject])).rows;
  assert.equal(row.length, 1);
  const claim = { id: row[0].id as string, workspaceId: workspace, subjectId: subject, attempts: 1, workerId: "fixture-web-read" };
  const reason = webReadRoute({}, []);
  const state = async () => (await pool.query("select status,last_error,lease_until from public.jobs where id=$1", [claim.id])).rows[0];
  // A configured route proceeds to the existing observation path without modifying the job.
  assert.equal(await admitWatchWebRoute(claim, q, webReadRoute({ AROVA_WEB_EGRESS_MODE: "direct" }, [])), true);
  await admitWatchWebRoute({ ...claim, attempts: 2 }, q, reason);
  await admitWatchWebRoute({ ...claim, workerId: "fixture-other" }, q, reason);
  assert.equal((await state()).status, "RUNNING");
  // Two actual PostgreSQL sessions: the held claim expires while the blocked finalizer waits.
  const blocker = await pool.connect();
  let waiting: Promise<boolean> | undefined;
  try {
    await blocker.query("begin");
    await blocker.query("select id from public.jobs where id=$1 for update", [claim.id]);
    waiting = admitWatchWebRoute(claim, q, reason);
    let observed = false;
    for (let i = 0; i < 100; i++) {
      const s = await blocker.query("select exists(select 1 from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid() and wait_event_type='Lock' and lower(query) like '%with owned as materialized%') as waiting");
      if (s.rows[0].waiting) { observed = true; break; }
      await new Promise(r => setTimeout(r, 30));
      await blocker.query("select pg_stat_clear_snapshot()");
    }
    assert.equal(observed, true);
    await blocker.query("update public.jobs set lease_until=clock_timestamp()-interval '1 second' where id=$1", [claim.id]);
    await blocker.query("commit");
  } finally { await blocker.query("rollback").catch(() => {}); blocker.release(); }
  assert.equal(await waiting, false);
  assert.equal((await state()).status, "RUNNING", "expired claim cannot finalize");
  await pool.query("update public.jobs set lease_until=clock_timestamp()+interval '1 hour' where id=$1", [claim.id]);
  assert.equal(await admitWatchWebRoute(claim, q, webReadRoute({ AROVA_WEB_EGRESS_MODE: "invalid" }, [])), false);
  const retired = await state();
  assert.equal(retired.status, "FAILED"); assert.equal(retired.lease_until, null); assert.match(retired.last_error, /AROVA_WEB_EGRESS_MODE/);
  assert.deepEqual(await snapshot(), before, "no strike, observation, pause, or rescheduling mutation");
  console.log("PASS watch routing disposition: valid, stale, expired and owned claims; original watch preserved");
}
