import { and, eq, max } from "drizzle-orm";
import { db } from "@/db";
import { events, skills, skillVersions } from "@/db/schema";
import { referenceFiles, sameReferenceFiles, type SkillReferenceFile } from "./skill-reference-files.ts";

type Change =
  | { kind: "edit"; instructions: string; grants: string[]; notes: string }
  | { kind: "references"; expectedVersion: number; files: SkillReferenceFile[] }
  | { kind: "rollback"; version: number }
  | { kind: "redraft"; runId: string; instructions: string; notes: string };
class ReviewError extends Error {}

/** Every writer of a successor/rollback takes the same parent lock as activation's UPDATE. */
export async function reviseSkill(workspaceId: string, skillId: string, change: Change) {
  try {
    return await db.transaction(async tx => {
      const [skill] = await tx.select().from(skills).where(and(eq(skills.id, skillId), eq(skills.workspaceId, workspaceId))).for("update");
      if (!skill) throw new ReviewError("Skill not found.");
      const versionRow = async (version: number) => (await tx.select().from(skillVersions).where(and(eq(skillVersions.skillId, skillId), eq(skillVersions.version, version))).limit(1))[0];
      const current = await versionRow(skill.currentVersion);
      if (!current || current.instructions !== skill.instructions) throw new ReviewError("Current skill history is inconsistent; nothing changed.");
      if (change.kind === "references" && (skill.status !== "draft" || skill.currentVersion !== change.expectedVersion)) throw new ReviewError("Pause this skill and refresh the current draft before editing its reference documents.");
      if (change.kind === "redraft" && (skill.status !== "draft" || skill.sourceRunId !== change.runId)) throw new ReviewError("The matching draft no longer belongs to this run.");
      if (change.kind === "rollback") {
        const target = await versionRow(change.version);
        if (!target) throw new ReviewError("That revision does not exist for this skill.");
        if (skill.status !== "draft" && !sameReferenceFiles(current.referenceFiles, target.referenceFiles)) throw new ReviewError("Pause and review the skill before restoring different reference documents.");
        await tx.update(skills).set({ instructions: target.instructions, toolGrants: target.toolGrants, currentVersion: target.version, updatedAt: new Date() }).where(eq(skills.id, skillId));
        await tx.insert(events).values({ workspaceId, type: "skill.rolled_back", detail: `Skill ${skillId} v${target.version}` });
        return target.version;
      }
      const before = referenceFiles(current.referenceFiles);
      const files = change.kind === "references" ? change.files : before;
      if (change.kind === "references" && sameReferenceFiles(before, files)) return skill.currentVersion;
      const [{ highest }] = await tx.select({ highest: max(skillVersions.version) }).from(skillVersions).where(eq(skillVersions.skillId, skillId));
      const version = Math.max(skill.currentVersion, highest ?? 0) + 1;
      const instructions = change.kind === "references" ? current.instructions : change.instructions;
      const toolGrants = change.kind === "edit" ? change.grants : current.toolGrants;
      const notes = change.kind === "references" ? "Reference documents updated" : change.notes;
      await tx.insert(skillVersions).values({ skillId, version, instructions, toolGrants, referenceFiles: files, notes });
      await tx.update(skills).set({ instructions, toolGrants, currentVersion: version, updatedAt: new Date() }).where(eq(skills.id, skillId));
      await tx.insert(events).values({ workspaceId, type: change.kind === "references" ? "skill.references_updated" : "skill.updated", detail: `Skill ${skillId} v${version}` });
      return version;
    });
  } catch (e) {
    if (e instanceof ReviewError) throw e;
    // Driver query parameters can carry private document bodies. Never echo or log them.
    throw new Error("Skill revision did not complete. Refresh before retrying.");
  }
}
