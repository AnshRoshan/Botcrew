import assert from "node:assert/strict";

// The mounted client must request only the selected workspace's recorded
// outcomes, never start a run or perform a board mutation to make this report.
export async function assertRunHistoryReview(page, url, board) {
  const id = "fc160000-0000-4000-8000-000000000001";
  const outcomes = ["completed", "failed", "cancelled", "timed_out", "unclassified"];
  const completedAt = "2026-01-02T11:00:00.000001Z";
  const run = { id, completedAt, outcome: "completed" };
  const through = "2026-01-02T12:00:00.000001Z";
  const report = (window, withRun) => ({
    window, from: window === "24h" ? "2026-01-01T12:00:00.000001Z" : "2025-12-26T12:00:00.000001Z",
    through, undated: withRun ? "2" : "0",
    groups: outcomes.map(outcome => ({
      outcome, total: withRun && outcome === "completed" ? "1" : "0",
      recent: withRun && outcome === "completed" ? [run] : [],
    })),
  });
  const reads = [];
  let releaseFirst;
  const firstRead = new Promise(resolve => { releaseFirst = resolve; });
  const expected = [{ window: "24h" }, { window: "24h", runId: id }, { window: "24h", runId: id },
    { window: "7d" }, { window: "7d" }, { window: "7d" }, { window: "7d" }, { window: "7d" }];
  await page.route("**/api/history/runs", async route => {
    const req = route.request();
    assert.equal(req.url(), new URL("/api/history/runs", url).href);
    assert.equal(req.method(), "POST", "the read-only report uses a form POST");
    assert.equal(req.headers()["x-arova-workspace"], board.workspace.id);
    assert.match(req.headers()["content-type"], /^application\/x-www-form-urlencoded(?:;|$)/);
    const form = [...new URLSearchParams(req.postData()).entries()];
    const index = reads.length;
    assert.deepEqual(form, Object.entries(expected[index]), "only the selected period and exact source id are sent");
    reads.push(Object.fromEntries(form));
    const workspaceId = board.workspace.id;
    if (index === 0) {
      await firstRead;
      return route.fulfill({ json: { workspaceId, review: report("24h", true) } });
    }
    if (index === 1) return route.fulfill({ json: { workspaceId, source: run } });
    if (index === 2) return route.fulfill({ json: { workspaceId, source: null } });
    if (index === 3) return route.fulfill({ json: { workspaceId, review: report("7d", false) } });
    if (index === 4) return route.fulfill({ status: 504, json: { error: "Synthetic timeout" } });
    if (index === 5) return route.fulfill({ json: { workspaceId: "foreign", review: report("7d", true) } });
    if (index === 6) return route.fulfill({ json: { workspaceId, review: { ...report("7d", false), groups: [] } } });
    return route.fulfill({ json: { workspaceId, review: report("7d", false) } });
  });

  try {
    await page.goto(url);
    await page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Automations", exact: true }).click();
    if (await page.locator("#section-panel.open").count()) await page.getByRole("button", { name: "Collapse panel" }).click();
    const tabs = page.getByRole("tablist", { name: "Automation sections" });
    const goals = tabs.getByRole("tab", { name: /Goals/ });
    // Keyboard selection, not a pointer-only interaction.
    const initial = tabs.getByRole("tab", { name: /^Routines/ });
    const controlRoom = tabs.getByRole("tab", { name: "24/7 control room" });
    await initial.focus();
    await initial.press("End");
    await page.getByRole("tabpanel", { name: "24/7 control room" }).getByRole("heading", { name: "Built-in worker" }).waitFor();
    assert.equal(await controlRoom.getAttribute("aria-selected"), "true");
    assert.equal(await controlRoom.evaluate(el => document.activeElement === el), true);
    await controlRoom.press("ArrowLeft");
    assert.equal(await goals.getAttribute("aria-selected"), "true");
    assert.equal(await goals.evaluate(el => document.activeElement === el), true);
    const panel = page.getByRole("region", { name: "Catch up on recorded runs" });
    await panel.getByRole("heading", { name: "Catch up on runs" }).waitFor();
    const period = panel.getByLabel("Review period");
    const read = panel.getByRole("button", { name: "Review runs" });
    const status = panel.getByRole("status");
    const inspect = panel.getByRole("button", { name: /^Inspect completed run fc160000/ });

    assert.equal(await period.inputValue(), "24h");
    assert.equal(reads.length, 0, "opening the panel does not fetch history");
    await read.focus();
    await read.press("Enter");
    await status.filter({ hasText: "Reading recorded runs…" }).waitFor();
    assert.equal(await read.isEnabled(), false);
    assert.equal(await inspect.count(), 0);
    releaseFirst();
    await panel.getByText("Completed: 1", { exact: true }).waitFor();
    await panel.getByText(/Known terminal records without an end time: 2 across all dates/).waitFor();
    await status.filter({ hasText: "1 recorded outcome." }).waitFor();
    for (const iso of [report("24h", true).from, through]) {
      const instant = panel.locator(`time[datetime="${iso}"]`);
      assert.ok((await instant.textContent()).endsWith(iso.slice(11, -1)), "visible UTC time preserves exact microseconds");
    }
    const completed = panel.locator("summary").filter({ hasText: "Completed: 1" });
    await completed.focus(); await completed.press("Enter");
    await inspect.focus(); await inspect.press("Enter");
    const source = panel.locator('dl[aria-label="Current source"]');
    await source.locator("code").filter({ hasText: id }).waitFor();
    await source.locator("time").filter({ hasText: completedAt }).waitFor();
    await status.filter({ hasText: "Current source loaded." }).waitFor();
    assert.equal(await inspect.evaluate(el => document.activeElement === el), true, "inspecting preserves keyboard focus");
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 850 });
      assert.ok(await panel.evaluate(el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1), "exact UTC bounds and identifiers reflow");
      assert.ok(await source.evaluate(el => el.scrollWidth <= el.clientWidth + 1), "source detail reflows");
    }
    await inspect.press("Enter");
    await status.filter({ hasText: "This source is no longer available" }).waitFor();
    assert.equal(await source.count(), 0, "missing lookup clears previous source");
    assert.equal(reads.length, 3);

    await period.selectOption("7d");
    assert.equal(reads.length, 3, "changing period clears state without issuing a read");
    assert.equal(await source.count(), 0);
    assert.equal(await inspect.count(), 0);
    await read.press("Enter");
    for (const label of ["Completed", "Failed", "Cancelled", "Timed out", "Unclassified"]) {
      await panel.getByText(label + ": 0", { exact: true }).waitFor();
    }
    assert.equal(await inspect.count(), 0);

    await read.press("Enter");
    await status.filter({ hasText: "The run history query timed out." }).waitFor();
    assert.equal(await panel.getByText("Completed: 0", { exact: true }).count(), 0, "a timeout is not a zero report");
    await read.press("Enter");
    await status.filter({ hasText: "Workspace changed. Refresh before reviewing runs." }).waitFor();
    assert.equal(await panel.getByText("Completed: 1", { exact: true }).count(), 0, "do not render another workspace's report");
    assert.equal(await inspect.count(), 0);
    await read.press("Enter");
    await status.filter({ hasText: "Run history is unavailable." }).waitFor();
    assert.equal(await panel.getByText(/No dated run outcomes in this period/).count(), 0, "malformed results are never a zero report");
    await read.press("Enter");
    await panel.getByText("Completed: 0", { exact: true }).waitFor();
    await panel.getByText(/No dated run outcomes in this period/).waitFor();
    assert.equal(await status.textContent(), "0 recorded outcomes.");
    assert.deepEqual(reads, expected);
  } finally {
    releaseFirst(); // Do not strand an intercepted request if an assertion fails.
  }
}
