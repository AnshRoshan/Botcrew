import { MAX_MEMBERS } from "./org.ts";

/** Structural snapshot of already loaded board rows. Never serialize source row
 * objects: only these explicitly selected labels and translated links belong here. */
export type TeamStructureSource = { id: string; name: string; leadAgentId: string | null };
export type SeatStructureSource = { id: string; teamId: string | null; name: string; role: string; managerId: string | null };
type StructureResult = { ok: true; json: string } | { ok: false; reason: string };
const refuse = (reason: string): StructureResult => ({ ok: false, reason });
const exactLabel = (value: unknown, max: number): value is string => typeof value === "string" &&
  value.length > 0 && value.length <= max && value === value.trim();

/** An export-only v1 document, not an executable or import plan. Preserve the
 * declared graph by identity, including a null (not explicitly selected) lead.
 * Legacy/stale unrepresentable structures are refused, never silently repaired. */
export function teamStructureTemplate(team: TeamStructureSource, members: readonly SeatStructureSource[]): StructureResult {
  if (typeof team.id !== "string" || !team.id || !exactLabel(team.name, 60)) return refuse("The team name cannot be represented within the template limits.");
  if (members.length < 1 || members.length > MAX_MEMBERS) return refuse(`A structural template must contain 1–${MAX_MEMBERS} seats.`);
  const byId = new Map<string, { key: string; row: SeatStructureSource }>();
  for (const [index, row] of members.entries()) {
    if (row.teamId !== team.id || typeof row.id !== "string" || !row.id || byId.has(row.id)) return refuse("Team membership is inconsistent; no template was prepared.");
    if (!exactLabel(row.name, 40) || !exactLabel(row.role, 80)) return refuse("A seat name or role cannot be represented within the template limits.");
    byId.set(row.id, { key: `seat-${index + 1}`, row });
  }
  if (team.leadAgentId !== null && !byId.has(team.leadAgentId)) return refuse("The selected lead is not in the visible team; no template was prepared.");
  for (const { row } of byId.values()) {
    // Bounded by the number of seats, checking identities rather than labels.
    const seen = new Set([row.id]);
    let manager = row.managerId;
    while (manager !== null) {
      const parent = byId.get(manager);
      if (!parent) return refuse("A reporting line refers to a seat outside this team; no template was prepared.");
      if (seen.has(manager)) return refuse("The reporting lines contain a cycle; no template was prepared.");
      seen.add(manager);
      manager = parent.row.managerId;
    }
  }
  const json = JSON.stringify({
    format: "botcrew-team-structure", version: 1,
    team: {
      name: team.name,
      leadSeatKey: team.leadAgentId === null ? null : byId.get(team.leadAgentId)!.key,
      seats: [...byId.values()].map(({ key, row }) => ({
        key, name: row.name, role: row.role,
        reportsTo: row.managerId === null ? null : byId.get(row.managerId)!.key,
      })),
    },
  }, null, 2) + "\n";
  if (new TextEncoder().encode(json).byteLength > 16_384) return refuse("The structural template exceeds its 16 KiB limit.");
  return { ok: true, json };
}
