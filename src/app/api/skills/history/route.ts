import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { skills, skillVersions as v } from "@/db/schema";
import { authorizeWorkspace } from "@/lib/workspace-access";
import { MAX_REFERENCE_FILES } from "@/lib/skill-reference-files";
import { DECLARED_GRANT_LABELS, HISTORY_PAGE, MAX_COMPARE_BYTES, MAX_DECLARED_GRANTS, MAX_GRANT_ENVELOPE_BYTES, MAX_REFERENCE_ENVELOPE_BYTES, skillHistory } from "@/lib/skill-history";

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
      const known = sql.join(DECLARED_GRANT_LABELS.map(label => sql`${label}`), sql`, `);
      return db.select({
        version: v.version,
        instructions: sql<string | null>`CASE WHEN octet_length(${v.instructions}) <= ${MAX_COMPARE_BYTES} THEN ${v.instructions} ELSE NULL END`,
        // Before expanding legacy JSON, bound the shape, count and bytes. PostgreSQL emits only
        // registry IDs or null placeholders, never unknown labels (which can contain arbitrary data).
        grantLabels: sql<unknown>`CASE WHEN jsonb_typeof(${v.toolGrants}) = 'array' THEN
          CASE WHEN jsonb_array_length(${v.toolGrants}) <= ${MAX_DECLARED_GRANTS}
            AND octet_length(${v.toolGrants}::text) <= ${MAX_GRANT_ENVELOPE_BYTES} THEN
            (SELECT COALESCE(jsonb_agg(CASE WHEN jsonb_typeof(g.value) = 'string'
             AND (g.value #>> '{}') IN (${known}) THEN g.value #>> '{}' ELSE NULL END), '[]'::jsonb)
             FROM jsonb_array_elements(${v.toolGrants}) AS g(value))
          END END`,
        // Read filename and UTF-8 length only; reference contents never leave PostgreSQL here.
        referenceMetadata: sql<unknown>`CASE WHEN jsonb_typeof(${v.referenceFiles}) = 'array' THEN
          CASE WHEN jsonb_array_length(${v.referenceFiles}) <= ${MAX_REFERENCE_FILES}
             AND octet_length(${v.referenceFiles}::text) <= ${MAX_REFERENCE_ENVELOPE_BYTES} THEN
            (SELECT COALESCE(jsonb_agg(CASE WHEN jsonb_typeof(doc.value) = 'object'
               AND jsonb_typeof(doc.value->'name') = 'string' AND jsonb_typeof(doc.value->'text') = 'string'
               AND octet_length(doc.value->>'name') <= 52 THEN
               jsonb_build_object('name', doc.value->>'name', 'bytes', octet_length(doc.value->>'text'))
               ELSE NULL END), '[]'::jsonb)
             FROM jsonb_array_elements(${v.referenceFiles}) AS doc(value))
          END END`,
      })
        .from(v).innerJoin(skills, eq(skills.id, v.skillId))
        .where(and(scope(workspace, skill), inArray(v.version, versions))).limit(2);
    },
  });
}
