import { test } from "node:test";
import assert from "node:assert/strict";
import { channelDayHeading } from "./channel-day-heading.ts";

// Local timestamps keep these calendar tests independent of the runner's time zone.
const day1 = "2026-01-02T09:00:00";
const day1Later = "2026-01-02T23:59:00";
const matchingLabel = "2032-01-02T00:01:00";
const matchingLabelLater = "2032-01-02T10:00:00";
const nextDay = "2032-01-03T00:01:00";

test("team channel uses short current-year labels but distinguishes matching dates in different years", () => {
  assert.equal(channelDayHeading(day1, undefined, 2026), "Friday, Jan 2");
  assert.equal(channelDayHeading(day1Later, day1, 2026), null);
  assert.equal(channelDayHeading(matchingLabel, day1Later, 2026), "Friday, Jan 2, 2032");
  assert.equal(channelDayHeading(day1, undefined, 2032), "Friday, Jan 2, 2026");
  assert.equal(channelDayHeading(matchingLabel, day1, 2032), "Friday, Jan 2");
  assert.equal(channelDayHeading(matchingLabel, day1, 2033), "Friday, Jan 2, 2032");
});

test("date separators preserve actual channel row order and do not filter any post kind", () => {
  const rows = Object.freeze([
    { id: "brief", kind: "message", createdAt: day1 },
    { id: "memory", kind: "channel_memory", createdAt: day1Later },
    { id: "answer", kind: "channel_post", createdAt: matchingLabel },
    { id: "notice", kind: "channel_opened", createdAt: matchingLabelLater },
    { id: "stopped", kind: "budget_stop", createdAt: nextDay },
  ]);
  assert.deepEqual(rows.map((post, index) => [post.id, channelDayHeading(post.createdAt, rows[index - 1]?.createdAt, 2032)]),
    [["brief", "Friday, Jan 2, 2026"], ["memory", null], ["answer", "Friday, Jan 2"], ["notice", null], ["stopped", "Saturday, Jan 3"]]);
});
