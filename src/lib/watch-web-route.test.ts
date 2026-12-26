import assert from "node:assert/strict";
import { test } from "node:test";
import { admitWatchWebRoute } from "./watch-web-route.ts";
import { webReadRoute } from "./web-read-route.ts";
import { watchFailure } from "./goals.ts";

test("no configured page route retires only this scheduled attempt; a genuine read failure still reaches the watch ladder", async () => {
  const claim = { id: "job", workspaceId: "space", subjectId: "watch", attempts: 2, workerId: "worker" };
  for (const [mode, blocked] of [[undefined, true], ["typo", true], ["managed", true], ["direct", false]] as const) {
    const calls: { sql: string; values: (string | number | null)[] }[] = [];
    const ready = await admitWatchWebRoute(claim, async (sql, values) => { calls.push({ sql, values }); }, webReadRoute({ AROVA_WEB_EGRESS_MODE: mode }, []));
    assert.equal(ready, !blocked); assert.equal(calls.length, blocked ? 1 : 0);
    if (blocked) {
      assert.deepEqual(calls[0].values.slice(0, 5), ["job", "space", "watch", 2, "worker"]);
      assert.match(String(calls[0].values[5]), /AROVA_WEB_EGRESS/);
      assert.doesNotMatch(calls[0].sql, /update\s+(?:public\.)?watches|insert\s+into|retrying/i);
    } else {
      // Configured transport errors still follow the existing per-watch failure policy.
      assert.equal(watchFailure(2).pause, true);
    }
  }
});
