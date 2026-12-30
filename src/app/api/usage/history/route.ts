import { and, asc, eq, gte, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { modelUsage } from "@/db/schema";
import { authorizeWorkspace } from "@/lib/workspace-access";
import { checkExpectedWorkspace } from "@/lib/workspace-context";
import { usageRange, usageReport, USAGE_ROW_LIMIT } from "@/lib/usage-history";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };
const error = (status: number, message: string) => Response.json({ error: message }, { status, headers });

export async function GET(request: Request) {
  const url = new URL(request.url), query = url.searchParams;
  const origin = request.headers.get("origin"), site = request.headers.get("sec-fetch-site");
  if ((origin && origin !== url.origin) || (site && site !== "same-origin" && site !== "none")) {
    return error(403, "Open the report from this workspace.");
  }
  try {
    const access = await authorizeWorkspace("read");
    if (!access.ok) return error(access.status, access.error);
    if (query.getAll("workspace").length > 1) return error(400, "Supply one displayed workspace.");
    const expected = checkExpectedWorkspace(query.get("workspace"), access.workspaceId, true);
    if (!expected.ok) return Response.json({ error: expected.error, code: expected.code }, { status: expected.status, headers });
    const period = usageRange(query);
    if (!period) return error(400, "Choose an inclusive UTC range of up to 31 days ending no later than today, using from and through (YYYY-MM-DD).");
    const rows = await db.transaction(async tx => {
      await tx.execute(sql`set local statement_timeout = '2500ms'`);
      return tx.select({
        day: modelUsage.day, calls: modelUsage.calls,
        // Do not echo a malformed legacy provider field (e.g. a pasted endpoint or credential URL).
        provider: sql<string | null>`case when ${modelUsage.provider} ~ '^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,79}$' then ${modelUsage.provider} else null end`,
        inputTokens: modelUsage.inputTokens, outputTokens: modelUsage.outputTokens, estimated: modelUsage.estimated,
      }).from(modelUsage).where(and(eq(modelUsage.workspaceId, access.workspaceId), sql`${modelUsage.calls} > 0`, gte(modelUsage.day, period.from), lte(modelUsage.day, period.through), sql`length(${modelUsage.day}) = 10`))
        .orderBy(asc(modelUsage.day), asc(modelUsage.provider)).limit(USAGE_ROW_LIMIT + 1);
    }, { accessMode: "read only" });
    if (rows.length > USAGE_ROW_LIMIT) return error(422, "Too many provider/day rows for one download. No partial report was returned; choose a shorter period.");
    return Response.json(usageReport(period, rows), { headers: { ...headers,
      "Content-Disposition": `attachment; filename="arova-model-usage-${period.from}-${period.through}.json"`,
    } });
  } catch {
    return error(503, "The usage report is unavailable. Try again.");
  }
}
