import { referenceFiles } from "./skill-reference-files.ts";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { skills, skillVersions } from "@/db/schema";

export class SkillBackupLimit extends Error {}
export const REFERENCE_BACKUP_BYTES = 4 * 1024 * 1024;

/** Pin the skill rows, their current pointers, and immutable histories to one MVCC snapshot. */
export async function captureSkillBackup(workspaceId: string, limit: number) {
  return db.transaction(async tx => {
    const scoped = sql`${skillVersions.skillId} in (select id from skills where workspace_id = ${workspaceId})`;
    const [budget] = await tx.select({ bytes: sql<number>`coalesce(sum(octet_length(${skillVersions.referenceFiles}::text)) filter (where ${skillVersions.referenceFiles} <> '[]'::jsonb),0)::float8` }).from(skillVersions).where(scoped);
    const withReferences = budget.bytes > 0;
    if (budget.bytes > REFERENCE_BACKUP_BYTES) throw new SkillBackupLimit("Reference history exceeds the 4 MiB portable backup limit. No partial export was produced; use the database backup procedure.");
    const skillRows = await tx.select().from(skills).where(eq(skills.workspaceId, workspaceId)).limit(limit + Number(withReferences));
    const versions = await tx.select().from(skillVersions).where(scoped).limit(limit + Number(withReferences));
    if (withReferences && (skillRows.length > limit || versions.length > limit)) throw new SkillBackupLimit("Complete skill history exceeds the portable backup record limit. Use the database backup procedure; no partial export was produced.");
    if (!withReferences) return { withReferences, skills: skillRows, skillVersions: versions.map(({ referenceFiles: _omitted, ...v }) => v) };
    const counts = new Map<string, number>();
    const current = new Map(skillRows.map(s => [s.id, s]));
    const covered = new Set<string>();
    for (const v of versions) {
      try { referenceFiles(v.referenceFiles); }
      catch { throw new SkillBackupLimit("A historical reference snapshot is not portable. Use the database backup procedure; no partial export was produced."); }
      counts.set(v.skillId, 1 + (counts.get(v.skillId) ?? 0));
      const s = current.get(v.skillId);
      if (s && s.currentVersion === v.version && s.instructions === v.instructions) covered.add(s.id);
    }
    if (covered.size !== skillRows.length) throw new SkillBackupLimit("Current skill revisions are incomplete. No partial export was produced.");
    return { withReferences, skills: skillRows.map(s => ({ ...s, exportedVersionCount: counts.get(s.id) })), skillVersions: versions };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
