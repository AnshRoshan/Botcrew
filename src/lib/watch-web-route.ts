import { webReadRoute } from "./web-read-route.ts";
type Claim = { id: string; workspaceId: string; subjectId: string | null; attempts: number; workerId: string };
type Query = (sql: string, values: (string | number | null)[]) => Promise<unknown>;

/** The tick already advanced nextCheckAt. Only retire this attempt, never mutate the watch. */
export async function admitWatchWebRoute(claim: Claim, query: Query, setup = webReadRoute()): Promise<boolean> {
  if (!("error" in setup)) return true;
  await query(`
    WITH owned AS MATERIALIZED (
      SELECT id, lease_until FROM public.jobs
      WHERE id=$1 AND workspace_id=$2 AND subject_id IS NOT DISTINCT FROM $3::uuid AND kind='watch_check'
        AND status='RUNNING' AND attempts=$4 AND worker_id=$5 FOR UPDATE
    )
    UPDATE public.jobs AS job SET status='FAILED', last_error=$6, lease_until=NULL, updated_at=clock_timestamp()
    FROM owned WHERE job.id=owned.id AND owned.lease_until > clock_timestamp()
  `, [claim.id, claim.workspaceId, claim.subjectId, claim.attempts, claim.workerId, setup.error]);
  // A stale attempt also stops here. There is no read, immediate retry, observed result or strike.
  return false;
}
