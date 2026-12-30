import { test } from "node:test";
import assert from "node:assert/strict";
import { teamStructureTemplate, type SeatStructureSource, type TeamStructureSource } from "./team-structure.ts";

const team = { id: "source-team-id", name: "Support", leadAgentId: "source-child-id", brief: "private-team-brief", creatorAgentId: "private-creator-id" };
const child = { id: "source-child-id", teamId: team.id, name: "Same label", role: "Researcher", managerId: "source-parent-id",
  instructions: "private-instructions", provider: "private-provider", status: "ACTIVE", capabilities: { toolGrants: ["private-grant"], secret: "private-credential" } };
const parent = { ...child, id: "source-parent-id", role: "Reviewer", managerId: null };
const decode = (source: TeamStructureSource, rows: readonly SeatStructureSource[]) => {
  const result = teamStructureTemplate(source, rows);
  assert.ok(result.ok, result.ok ? undefined : result.reason);
  return { json: result.json, value: JSON.parse(result.json) };
};

test("structural v1 projects only exact allowed fields and identity-based links, including a non-root selected lead", () => {
  const { json, value } = decode(team, Object.freeze([Object.freeze(child), Object.freeze(parent)]));
  assert.deepEqual(value, { format: "botcrew-team-structure", version: 1, team: { name: "Support", leadSeatKey: "seat-1", seats: [
    { key: "seat-1", name: "Same label", role: "Researcher", reportsTo: "seat-2" },
    { key: "seat-2", name: "Same label", role: "Reviewer", reportsTo: null },
  ] } });
  for (const forbidden of ["source-", "private-", "instructions", "capabilities", "provider", "toolGrants", "status", "managerId", "teamId", "brief"]) assert.ok(!json.includes(forbidden), forbidden);
});

test("reordered input keeps the original graph and null means no explicitly selected lead", () => {
  const out = decode({ ...team, leadAgentId: null }, [parent, child]).value;
  assert.equal(out.team.leadSeatKey, null);
  assert.deepEqual(out.team.seats, [
    { key: "seat-1", name: "Same label", role: "Reviewer", reportsTo: null },
    { key: "seat-2", name: "Same label", role: "Researcher", reportsTo: "seat-1" },
  ]);
});

test("invalid graphs refuse instead of rebinding missing, ambiguous, cross-team or cyclic links", () => {
  const cases: [TeamStructureSource, SeatStructureSource[]][] = [
    [team, [child]],
    [team, [child, { ...parent, teamId: "another-team" }]],
    [team, [child, child]],
    [{ ...team, leadAgentId: "another-seat" }, [child, parent]],
    [team, [{ ...child, managerId: child.id }, parent]],
    [team, [child, { ...parent, managerId: child.id }]],
    [team, [{ ...child, id: "" }, parent]],
    [team, [{ ...child, managerId: "removed-seat" }, parent]],
  ];
  for (const [source, members] of cases) {
    const result = teamStructureTemplate(source, members);
    assert.equal(result.ok, false);
    assert.equal("json" in result, false);
    assert.ok(!JSON.stringify(result).includes("source-"));
  }
});

test("bounded team and labels are validated without truncation, normalization or empty seat export", () => {
  const root = { ...team, leadAgentId: null };
  assert.equal(teamStructureTemplate(root, []).ok, false);
  const rows = Array.from({ length: 12 }, (_, index) => ({ ...parent,
    id: String(index), name: "名".repeat(40), role: "é".repeat(80) }));
  assert.equal(teamStructureTemplate(root, rows).ok, true);
  assert.equal(teamStructureTemplate(root, [...rows, { ...parent, id: "extra" }]).ok, false);
  for (const source of [{ ...root, name: "" }, { ...root, name: "x".repeat(61) }, { ...root, name: " padded " }]) {
    assert.equal(teamStructureTemplate(source, rows).ok, false);
  }
  for (const bad of [{ ...parent, name: "x".repeat(41) }, { ...parent, name: "" }, { ...parent, role: "x".repeat(81) }, { ...parent, role: " padded " }]) {
    assert.equal(teamStructureTemplate(root, [bad]).ok, false);
  }
});
