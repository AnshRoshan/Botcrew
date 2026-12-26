import test from "node:test";
import assert from "node:assert/strict";
import { parseSchedule, nextRunAt } from "./scheduler.ts";
import { ROUTINE_STARTERS, applyRoutineStarter, hasCustomRoutineDraft, routineDraftIdentity } from "./routine-starters.ts";

const draft = { name: "", description: "", schedule: "Every day at 8:00 AM", agentId: "selected-seat" };

test("every starter creates an editable bounded draft with an executable schedule", () => {
  assert.equal(new Set(ROUTINE_STARTERS.map(item => item.id)).size, ROUTINE_STARTERS.length);
  for (const recipe of ROUTINE_STARTERS) {
    const filled = applyRoutineStarter(draft, recipe.id);
    assert.equal(filled.agentId, draft.agentId);
    assert.equal(draft.name, "");
    assert.equal(draft.description, "");
    assert.equal(filled.name, recipe.name);
    assert.ok(filled.name.length <= 100 && filled.name.trim());
    assert.ok(filled.description.length <= 4000 && filled.description.trim());
    assert.match(filled.description, /may be incomplete/);
    assert.match(filled.description, /do not send it elsewhere or take actions/);
    assert.ok(filled.schedule.length <= 120);
    assert.ok(parseSchedule(filled.schedule));
    for (const timezone of ["UTC", "Asia/Kolkata", "America/New_York"]) {
      assert.ok(nextRunAt(filled.schedule, timezone, new Date("2026-03-07T20:00:00Z")));
    }
    filled.description += " My notes.";
    assert.notEqual(filled.description, recipe.description);
  }
});
test("applying a template never mutates the original draft and confirmation identity is scoped to all fields", () => {
  const started = { ...draft, name: "My name", description: "My personal instructions" };
  assert.equal(hasCustomRoutineDraft(draft), false);
  assert.equal(hasCustomRoutineDraft(started), true);
  assert.equal(hasCustomRoutineDraft({ ...draft, description: " " }), true);
  assert.equal(hasCustomRoutineDraft({ ...draft, schedule: "Weekdays at 9:00 AM" }), true);
  assert.equal(hasCustomRoutineDraft({ ...draft, schedule: "Every day at 10:00 AM" }), true);
  const id = routineDraftIdentity(started, "priorities");
  for (const patch of [{ agentId: "new-seat" }, { name: "edited" }, { description: "new text" }, { schedule: "Every day at 9:00 AM" }]) {
    assert.notEqual(routineDraftIdentity({ ...started, ...patch }, "priorities"), id);
  }
  assert.notEqual(routineDraftIdentity(started, "decisions"), id);
  assert.equal(started.name, "My name");
  assert.equal(started.description, "My personal instructions");
});
