import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { skills, skillVersions } from "@/db/schema";
import { authorizeWorkspace } from "@/lib/workspace-access";
import { checkExpectedWorkspace } from "@/lib/workspace-context";
import { referenceFiles } from "@/lib/skill-reference-files";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };
/** Return only explicitly requested, authenticated workspace content. Read-only, no model calls. */
export async function GET(request: Request) {
  const url = new URL(request.url), p = url.searchParams;
  const origin = request.headers.get("origin"), site = request.headers.get("sec-fetch-site");
  if ((origin && origin !== url.origin) || (site && site !== "same-origin" && site !== "none")) {
    return NextResponse.json({ error: "Open reference documents from this workspace." }, { status: 403, headers });
  }
  try {
    const access = await authorizeWorkspace("read");
    if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status, headers });
    if (["workspace", "skill", "version"].some(k => p.getAll(k).length > 1)) return NextResponse.json({ error: "Supply each selector only once." }, { status: 400, headers });
    const expected = checkExpectedWorkspace(p.get("workspace"), access.workspaceId, true);
    if (!expected.ok) return NextResponse.json({ error: expected.error, code: expected.code }, { status: expected.status, headers });
    const id = z.string().uuid().safeParse(p.get("skill"));
    const rawVersion = p.get("version") ?? "", version = Number(rawVersion);
    if (!id.success || !/^[1-9][0-9]{0,9}$/.test(rawVersion) || version > 2147483647) return NextResponse.json({ error: "Choose a skill and a stored version." }, { status: 400, headers });
    const [row] = await db.select({ files: skillVersions.referenceFiles }).from(skillVersions).innerJoin(skills, eq(skills.id, skillVersions.skillId))
      .where(and(eq(skills.workspaceId, access.workspaceId), eq(skills.id, id.data), eq(skillVersions.version, version))).limit(1);
    if (!row) return NextResponse.json({ error: "Skill revision not found." }, { status: 404, headers });
    return NextResponse.json({ skillId: id.data, version, files: referenceFiles(row.files) }, { headers });
  } catch { return NextResponse.json({ error: "Reference documents could not be read." }, { status: 500, headers }); }
}
