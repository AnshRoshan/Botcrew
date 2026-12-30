import { test } from "node:test";
import assert from "node:assert/strict";
import { earlierPage, HISTORY_PAGE_SIZE, mergeEarlierMessages, seatConversationTimeline, submitComposerOnEnter } from "./chat-ui.ts";

test("the history page looks ahead, and reverses only the rows being returned", () => {
  const rows = Array.from({ length: HISTORY_PAGE_SIZE + 1 }, (_, i) => i);
  const page = earlierPage(rows);
  assert.equal(page.earlierHasMore, true);
  assert.deepEqual(page.earlier, rows.slice(0, HISTORY_PAGE_SIZE).reverse());
  assert.equal(earlierPage(rows.slice(1)).earlierHasMore, false, "last full page has no more rows");
  assert.deepEqual(earlierPage([3, 2, 1]), { earlier: [1, 2, 3], earlierHasMore: false });
  assert.deepEqual(earlierPage([]), { earlier: [], earlierHasMore: false });
});

test("two earlier pages retain recent and intermediate history, deduplicated by row id", () => {
  const row = (id: string) => ({ id, text: id });
  const latest = [row("d"), row("e")];
  const first = mergeEarlierMessages(latest, [row("b"), row("c"), { id: "d", text: "overlap" }]);
  const second = mergeEarlierMessages(first, [row("a"), row("a"), row("b")]);
  assert.deepEqual(second.map(r => r.id), ["a", "b", "c", "d", "e"]);
  assert.equal(second.find(r => r.id === "d")?.text, "d", "newer copy wins");
  assert.deepEqual(latest, [row("d"), row("e")], "current state is not mutated");
});

test("both composers must send only a plain, non-composing Enter", () => {
  function key(overrides: { key?: string; shiftKey?: boolean; isComposing?: boolean; keyCode?: number } = {}) {
    let sent = 0, prevented = 0;
    submitComposerOnEnter({
      key: overrides.key ?? "Enter", shiftKey: overrides.shiftKey ?? false,
      nativeEvent: { isComposing: overrides.isComposing ?? false, keyCode: overrides.keyCode ?? 13 },
      currentTarget: { form: { requestSubmit: () => { sent++; } } },
      preventDefault: () => { prevented++; },
    });
    return { sent, prevented };
  }
  assert.deepEqual(key(), { sent: 1, prevented: 1 });
  for (const ignored of [{ shiftKey: true }, { isComposing: true }, { keyCode: 229 }, { key: "Escape" }]) {
    assert.deepEqual(key(ignored), { sent: 0, prevented: 0 });
  }
});


const datedMessage = (id: string, createdAt: string, kind = "message") => ({ id, createdAt, kind });
const dateLabel = (stamp: string) => stamp.slice(0, 10);

test("seat day headings follow the visible conversation rather than hidden proposal positions", () => {
  const rows = Object.freeze([
    datedMessage("a", "2026-01-01T09:00:00"),
    datedMessage("proposal-1", "2026-01-01T11:00:00", "memory_proposal"),
    datedMessage("b", "2026-01-01T12:00:00"),
    datedMessage("proposal-2", "2026-01-02T11:00:00", "memory_proposal"),
    datedMessage("c", "2026-01-03T10:00:00"),
    datedMessage("d", "2026-01-03T11:00:00"),
    datedMessage("e", "2026-01-04T00:01:00", "provider_error"),
  ]);
  const result = seatConversationTimeline(rows, dateLabel);
  assert.deepEqual(result.map(({ message, heading }) => [message.id, heading]), [
    ["a", "2026-01-01"], ["b", null], ["c", "2026-01-03"], ["d", null], ["e", "2026-01-04"],
  ]);
  assert.equal(result[2].message, rows[4]);
  assert.equal(rows.length, 7);
  assert.deepEqual(seatConversationTimeline(rows.filter(row => row.kind === "memory_proposal"), dateLabel), []);
  assert.deepEqual(seatConversationTimeline([], dateLabel), []);
});

test("local day identity includes the year even when the formatted heading repeats", () => {
  const rows = [
    datedMessage("one", "2026-01-02T11:00:00"),
    datedMessage("another", "2032-01-02T11:00:00"),
  ];
  assert.deepEqual(seatConversationTimeline(rows, () => "Friday, Jan 2").map(row => row.heading),
    ["Friday, Jan 2", "Friday, Jan 2"]);
});

test("long seat history projects each input once and formats only the visible day starts", () => {
  let reads = 0, labels = 0;
  const rows = Array.from({ length: 20_000 }, (_, index) => {
    const day = index < 10_000 ? "2026-01-02" : "2026-01-03";
    return {
      id: String(index), kind: index % 2 === 0 ? "memory_proposal" : "message",
      get createdAt() { reads++; return `${day}T12:00:00`; },
    };
  });
  const timeline = seatConversationTimeline(rows, timestamp => { labels++; return dateLabel(timestamp); });
  assert.equal(timeline.length, 10_000);
  assert.equal(timeline[0].message.id, "1");
  assert.equal(timeline.at(-1)?.message.id, "19999");
  assert.deepEqual(timeline.filter(row => row.heading !== null).map(row => row.heading), ["2026-01-02", "2026-01-03"]);
  assert.equal(labels, 2);
  // One timestamp read per visible row, plus the two formatted day starts.
  assert.equal(reads, 10_002);
});
