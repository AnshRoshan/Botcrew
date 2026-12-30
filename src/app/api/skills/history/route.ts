import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { skills, skillVersions as v } from "@/db/schema";
import { authorizeWorkspace } from "@/lib/workspace-access";
import { HISTORY_PAGE, MAX_COMPARE_BYTES, skillHistory } from "@/lib/skill-history";

export const dynamic = "force-dynamic";
const scope = (workspace: string, skill: string) => and(eq(skills.workspaceId, workspace), eq(skills.id, skill));
export function GET(request: Request) {
  return skillHistory(request, {
    authorize: () => authorizeWorkspace("read"),
    async list(workspace, skill, before) {
      const rows = await db.select({ version: v.version, createdAt: v.createdAt })
        .from(v).innerJoin(skills, eq(skills.id, v.skillId))
        .where(and(scope(workspace, skill), before === null ? undefined : lt(v.version, before)))
        .orderBy(desc(v.version)).limit(HISTORY_PAGE + 1);
      return rows.map(row => ({ version: row.version, createdAt: row.createdAt.toISOString() }));
    },
    async compare(workspace, skill, versions) {
      // Limit in PostgreSQL itself; oversized legacy rows never reach the app or browser.
      return db.select({ version: v.version, instructions: sql<string | null>
        `CASE WHEN octet_length(${v.instructions}) <= ${MAX_COMPARE_BYTES} THEN ${v.instructions} ELSE NULL END` })
        .from(v).innerJoin(skills, eq(skills.id, v.skillId))
        .where(and(scope(workspace, skill), inArray(v.version, versions))).limit(2);
    },
  });
}
