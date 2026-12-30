import assert from "node:assert/strict";

// Use the mounted Settings page. Intercept every import: even the explicit
// confirmation exercises only an in-memory refusal response, never a restore.
export async function assertWorkspaceTransfer(page, url, board, owner) {
  const imports = [];
  await page.route("**/api/import", async route => {
    const req = route.request();
    imports.push({ method: req.method(), workspace: req.headers()["x-arova-workspace"], text: req.postData() });
    await route.fulfill({ status: 422, json: { error: "Synthetic refusal; no workspace created." } });
  });
  async function clickVisible(button) {
    const menu = page.getByRole("button", { name: "Open the section menu" });
    if (!(await button.isVisible()) && await menu.isVisible()) await menu.click();
    await button.click();
  }
  const settings = page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Settings", exact: true });
  await page.goto(url);
  await page.locator(".workbench").waitFor();
  await clickVisible(settings);
  const workspaceTab = page.locator("#section-panel").getByRole("button", { name: /^Workspace(?:\s|$)/ });
  // Opening a section in compact mode intentionally opens its modal drawer
  // and makes the underlying sheet inert. A programmatic setInputFiles can
  // still stage a file there; a keyboard user cannot interact until choosing
  // the destination. Exercise that real navigation before the file picker.
  await clickVisible(workspaceTab);
  const main = page.locator("#workspace-main");
  async function waitForInteractiveSheet() {
    await page.waitForFunction(() => document.querySelector("#workspace-main")?.inert === false);
    assert.equal(await main.getAttribute("inert"), null);
  }
  await waitForInteractiveSheet();
  const group = page.getByRole("region", { name: "Export and restore" });
  const file = group.getByLabel("Choose a full JSON export");
  const create = group.getByRole("button", { name: "Create paused workspace" });
  const clear = group.getByRole("button", { name: "Clear selection" });
  const link = group.getByRole("link", { name: "Export full JSON" });
  await group.waitFor();
  assert.equal(await link.getAttribute("href"), "/api/export?mode=full&workspace=" + encodeURIComponent(board.workspace.id));
  assert.equal(await file.isEnabled(), owner);
  assert.equal(await create.count(), 0);
  if (!owner) {
    await group.getByText(/Only a signed-in owner can restore/).waitFor();
    return;
  }

  const name = "synthetic-" + "monthly-".repeat(15) + "workspace.json";
  const bytes = '{"fixture":"contents-never-displayed"}';
  const data = { name, mimeType: "application/json", buffer: Buffer.from(bytes) };
  await file.setInputFiles(data);
  await group.getByText(name, { exact: true }).waitFor();
  assert.equal(await group.getByText(/contents-never-displayed/).count(), 0);
  assert.equal(await create.isEnabled(), true);
  assert.deepEqual(imports, [], "choosing a file is local and does not validate or create anything");
  assert.ok(await group.evaluate(el => el.scrollWidth <= el.clientWidth + 1), "long file name must wrap within its settings region");
  await clear.focus();
  assert.ok(await clear.evaluate(el => document.activeElement === el), "Clear selection is keyboard reachable");
  await page.keyboard.press("Enter");
  await group.getByText("Selection cleared. No file was sent.").waitFor();
  assert.ok(await file.evaluate(el => document.activeElement === el));
  assert.equal(await create.count(), 0);

  await file.setInputFiles(data);
  await file.setInputFiles({ ...data, name: "empty.json", buffer: Buffer.alloc(0) });
  await group.getByText(/This file is empty/).waitFor();
  assert.equal(await create.count(), 0, "invalid replacement must not keep the older file actionable");
  await file.setInputFiles(data);
  await clickVisible(page.getByRole("button", { name: /Models & usage/ }));
  await clickVisible(workspaceTab);
  await waitForInteractiveSheet();
  await group.waitFor();
  assert.equal(await create.count(), 0, "leaving Workspace settings discards a selection");
  assert.deepEqual(imports, []);

  await file.setInputFiles(data);
  await create.focus();
  assert.ok(await create.evaluate(el => document.activeElement === el), "Create paused workspace is keyboard reachable");
  await page.keyboard.press("Enter");
  await page.getByText("Synthetic refusal; no workspace created.", { exact: true }).waitFor();
  assert.deepEqual(imports, [{ method: "POST", workspace: board.workspace.id, text: bytes }]);
  assert.equal(await create.count(), 0, "a refused or uncertain attempt is never automatically replayed");
}
