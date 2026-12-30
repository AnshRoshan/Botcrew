import { checkExpectedWorkspace } from "./workspace-context.ts";
import { isReferenceName, MAX_REFERENCE_BYTES, MAX_REFERENCE_FILES } from "./skill-reference-files.ts";
import { TOOL_REGISTRY } from "./tools.ts";

/** Pagination uses immutable version numbers, not offsets or mutable timestamps. */
export const HISTORY_PAGE = 10;
export const MAX_COMPARE_BYTES = 16 * 1024;
const MAX_VERSION = 2147483647;
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
export type RevisionInfo = { version: number; createdAt: string };
export const MAX_DECLARED_GRANTS = 20;
export const MAX_GRANT_ENVELOPE_BYTES = 8192;
export const MAX_REFERENCE_ENVELOPE_BYTES = 24576;
export const DECLARED_GRANT_LABELS = TOOL_REGISTRY.map(t => t.id);
export type DeclaredGrants = { labels: string[]; omitted: number };
export type ReferenceMetadata = { name: string; bytes: number };
export type RevisionText = { version: number; instructions: string; declaredGrants: DeclaredGrants | null; referenceDocuments: ReferenceMetadata[] | null };
type CompareRow = { version: number; instructions: string | null; grantLabels?: unknown; referenceMetadata?: unknown };

/** The stored strings are declarations, not effective permissions. Unknown values are never echoed. */
function declaredGrantSummary(value: unknown): DeclaredGrants | null {
  if (!Array.isArray(value) || value.length > MAX_DECLARED_GRANTS) return null;
  const allowed = new Set(DECLARED_GRANT_LABELS), labels = new Set<string>();
  let omitted = 0;
  for (const item of value) {
    if (typeof item === "string" && allowed.has(item)) labels.add(item);
    else omitted++;
  }
  return { labels: [...labels].sort(), omitted };
}
function referenceSummary(value: unknown): ReferenceMetadata[] | null {
  if (!Array.isArray(value) || value.length > MAX_REFERENCE_FILES) return null;
  const seen = new Set<string>(), items: ReferenceMetadata[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item) || Object.keys(item).some(key => key !== "name" && key !== "bytes")) return null;
    const { name, bytes } = item;
    if (!isReferenceName(name) || seen.has(name.toLowerCase()) || !Number.isInteger(bytes) || bytes <= 0 || bytes > MAX_REFERENCE_BYTES) return null;
    seen.add(name.toLowerCase());
    items.push({ name, bytes });
  }
  return items.sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}
type Access = { ok: true; workspaceId: string } | { ok: false; status: number; error: string };
export type HistoryReader = {
  authorize: () => Promise<Access>;
  list: (workspace: string, skill: string, before: number | null) => Promise<RevisionInfo[]>;
  compare: (workspace: string, skill: string, versions: [number, number]) => Promise<CompareRow[]>;
};
function version(s: string | null) {
  return s !== null && /^[1-9][0-9]{0,9}$/.test(s) && Number(s) <= MAX_VERSION ? Number(s) : null;
}
const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };
const reply = (value: unknown, status = 200) => Response.json(value, { status, headers });
export async function skillHistory(request: Request, reader: HistoryReader): Promise<Response> {
  try {
    const url = new URL(request.url), params = url.searchParams;
    const origin = request.headers.get("origin"), site = request.headers.get("sec-fetch-site");
    if ((origin !== null && origin !== url.origin) || (site !== null && !["same-origin", "none"].includes(site))) {
      return reply({ error: "Open skill history from this workspace." }, 403);
    }
    const access = await reader.authorize();
    if (!access.ok) return reply({ error: access.error }, access.status);
    const allowed = new Set(["workspace", "skill", "before", "left", "right"]);
    for (const key of params.keys()) if (!allowed.delete(key)) return reply({ error: "Invalid revision selectors." }, 400);
    const expected = checkExpectedWorkspace(params.get("workspace"), access.workspaceId, true);
    if (!expected.ok) return reply({ error: expected.error, code: expected.code }, expected.status);
    const skill = params.get("skill") ?? "";
    if (!uuid.test(skill)) return reply({ error: "Choose a skill." }, 400);
    if (params.has("left") || params.has("right")) {
      const left = version(params.get("left")), right = version(params.get("right"));
      if (!left || !right || left === right || params.has("before")) return reply({ error: "Choose two different stored versions." }, 400);
      const rows = await reader.compare(access.workspaceId, skill, [left, right]);
      const pair = [left, right].map(v => rows.find(row => row.version === v));
      if (pair.some(row => !row)) return reply({ error: "Skill revision not found." }, 404);
      if (pair.some(row => typeof row?.instructions !== "string" || new TextEncoder().encode(row.instructions).length > MAX_COMPARE_BYTES)) {
        return reply({ error: "A revision is too large to compare here." }, 422);
      }
      return reply({ skillId: skill, comparison: pair.map(row => ({
        version: row!.version, instructions: row!.instructions,
        declaredGrants: declaredGrantSummary(row!.grantLabels),
        referenceDocuments: referenceSummary(row!.referenceMetadata),
      })) });
    }
    const before = version(params.get("before"));
    if (params.has("before") && before === null) return reply({ error: "Invalid page cursor." }, 400);
    const rows = await reader.list(access.workspaceId, skill, before);
    const revisions = rows.slice(0, HISTORY_PAGE).map(({ version, createdAt }) => ({ version, createdAt }));
    return reply({ skillId: skill, revisions, nextBefore: rows.length > HISTORY_PAGE ? revisions[HISTORY_PAGE - 1].version : null });
  } catch {
    // SQL drivers can include bind parameters and row content in error messages.
    return reply({ error: "Skill history could not be read." }, 500);
  }
}
