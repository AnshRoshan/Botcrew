import { checkDatabaseConnectivity, connectivityResponse, createReadinessProbe } from "@/lib/schema-readiness";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const probe = createReadinessProbe(checkDatabaseConnectivity);

/** Connectivity only: bounded and coalesced, even if application requests exhaust the pool. */
export async function GET() {
  return connectivityResponse(await probe());
}
