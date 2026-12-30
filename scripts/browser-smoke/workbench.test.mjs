import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { assertBoardPolling } from "../fixtures/board-polling-smoke.mjs";
import { approvalFocusCases, assertApprovalFocus } from "../fixtures/approval-focus-smoke.mjs";
import { assertLegacyDialogs } from "../fixtures/legacy-dialog-smoke.mjs";
import { assertWorkbenchAccess } from "../fixtures/workbench-access-smoke.mjs";
import { assertWorkspaceHistoryDiscovery } from "./workspace-history.mjs";
import { assertRunHistoryReview } from "./run-history-review.mjs";
import { boardFixture, seat } from "./fixture.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const originHost = "127.0.0.1";
const listen = async server => {
  server.listen(0, originHost);
  await once(server, "listening");
  return server.address().port;
};
const close = server => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
const json = (res, data, status = 200) => res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(data));
const sendFrame = (res, data) => res.write(`data: ${JSON.stringify(data)}\n\n`);
const syntheticDate = "2026-01-02T12:00:00Z";
const message = (id, content, subject, flags = {}) => ({ id, role: "assistant", content, kind: "message", createdAt: syntheticDate, metadata: flags, ...subject });

async function startBuiltWorkbench(t) {
  for (const name of [".env", ".env.local", ".env.production", ".env.production.local"]) {
    assert.ok(!existsSync(root + name), `Use a checkout without ${name} for the synthetic browser harness.`);
  }
  assert.ok(existsSync(root + ".next/BUILD_ID"), "Build the production Workbench before running the smoke suite.");
  const reserve = createServer();
  const port = await listen(reserve);
  await close(reserve);
  let log = "";
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", originHost, "--port", String(port)], {
    cwd: root,
    env: { PATH: process.env.PATH, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", SCHEDULER_WORKER: "off", DATABASE_URL: "postgresql://fixture:fixture@127.0.0.1:1/browser_fixture_never_connected" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = once(child, "exit");
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    const kill = setTimeout(() => child.kill("SIGKILL"), 3000).unref();
    try { await exited; } finally { clearTimeout(kill); }
  });
  for (const pipe of [child.stdout, child.stderr]) pipe.on("data", chunk => { log = (log + chunk).slice(-3000); });
  for (let n = 0; n < 60; n++) {
    if (child.exitCode !== null || child.signalCode !== null) assert.fail(log);
    try {
      const res = await fetch(`http://${originHost}:${port}/`, { redirect: "error", signal: AbortSignal.timeout(1000) });
      const text = await res.text();
      if (res.ok && text.includes("/_next/")) return port;
    } catch { /* Start-up is bounded; next attempt checks the process state. */ }
    await delay(100);
  }
  assert.fail(`Built Workbench did not start: ${log}`);
}

async function openFixture(t, browser, appPort, width, { board = boardFixture(), signIn = false, onAction, attachment, touch = false, height = 850 } = {}) {
  const requests = [];
  const unexpected = [];
  const runtimeErrors = [];
  const sockets = [];
  const provider = createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url, "http://fixture.invalid").pathname;
      if (pathname === "/api/push/vapid" && req.method === "GET") return json(res, { configured: false }, 501);
      if (pathname === "/api/board" && req.method === "GET") {
        if (signIn) return json(res, { code: "SIGN_IN_REQUIRED", providers: [{ name: "stub", label: "Synthetic IdP" }], error: "Sign in." }, 401);
        return json(res, board);
      }
      if (pathname === "/api/board" && req.method === "POST") {
        let bytes = "";
        for await (const chunk of req) {
          bytes += chunk.toString();
          assert.ok(bytes.length < 32_000, "fixture request exceeded expected size");
        }
        const body = JSON.parse(bytes);
        requests.push({ body, workspace: req.headers["x-arova-workspace"] });
        assert.equal(req.headers["x-arova-workspace"], board.workspace.id);
        if (onAction) return await onAction(req, res, body);
      }
      if (pathname === "/api/upload" && req.method === "POST" && attachment) {
        let bytes = "";
        for await (const chunk of req) {
          bytes += chunk.toString();
          assert.ok(bytes.length < 4096, "fixture upload exceeded expected size");
        }
        assert.match(bytes, /fixture\.txt/);
        return json(res, { ok: true, attachments: [attachment] });
      }
      // Only fetch built page assets from the isolated child; never proxy a real API.
      if (req.method === "GET" && (pathname === "/" || pathname === "/favicon.ico" || pathname === "/icon.svg" || pathname === "/manifest.webmanifest" || pathname === "/icon-192.png" || pathname === "/icon-512.png" || pathname === "/apple-touch-icon.png" || pathname === "/brand/crew-network.webp" || pathname.startsWith("/_next/static/"))) {
        const upstream = httpRequest({ host: originHost, port: appPort, path: req.url, method: "GET" }, response => {
          res.writeHead(response.statusCode, response.headers);
          response.pipe(res);
        });
        upstream.on("error", error => { unexpected.push(error.message); res.destroy(); });
        upstream.end();
        return;
      }
      unexpected.push(`${req.method} ${pathname}`);
      return json(res, { error: "Unexpected browser fixture request" }, 400);
    } catch (error) {
      unexpected.push(error.message);
      if (res.headersSent) res.destroy();
      else return json(res, { error: "Fixture assertion failed" }, 500);
    }
  });
  const port = await listen(provider);
  t.after(() => close(provider));
  const url = `http://${originHost}:${port}/`;
  const context = await browser.newContext({ viewport: { width, height }, timezoneId: "UTC", serviceWorkers: "block", hasTouch: touch });
  t.after(async () => {
    try { await context.close(); }
    finally {
      assert.deepEqual(unexpected, []);
      assert.deepEqual(runtimeErrors, []);
      assert.deepEqual(sockets, []);
    }
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", error => runtimeErrors.push(error.message));
  page.on("websocket", socket => sockets.push(socket.url()));
  await context.route("**/*", route => new URL(route.request().url()).origin === new URL(url).origin
    ? route.continue() : route.abort("blockedbyclient"));
  return { page, url, requests };
}

const shown = locator => locator.waitFor({ state: "visible" });
const focused = async (page, locator) => {
  const handle = await locator.elementHandle();
  try { await page.waitForFunction(el => document.activeElement === el, handle); }
  finally { await handle.dispose(); }
};
const noOverflow = async page => {
  const dimensions = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  assert.ok(dimensions[0] <= dimensions[1], `horizontal page overflow: ${dimensions.join(" > ")}`);
};
async function activateSeat(page, name) {
  const composer = page.locator("#workspace-main:not([inert])").getByRole("textbox", { name: `Message ${name}`, exact: true });
  const agentRail = page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Agents", exact: true });
  // A first board read may still be in flight after goto. Wait for the real
  // workspace before inspecting state: a remembered/history seat can open
  // directly, with Agents active but its compact drawer closed.
  await shown(agentRail);
  if (await composer.isVisible()) return composer;

  const bench = page.locator('#section-panel[aria-label="The bench panel"]:not([inert])');
  // The rail opens an inactive destination or a collapsed active panel.
  // Inspect the actual interactive panel instead of inferring it from viewport
  // or assuming an active section always has its drawer open.
  if (!(await bench.isVisible())) await agentRail.click();
  await shown(bench);
  assert.equal(await agentRail.getAttribute("aria-current"), "page");
  const seat = bench.getByRole("button", { name: new RegExp(name) }).first();
  await shown(seat);
  await seat.click();
  await shown(composer);
  return composer;
}

test("Workbench Chromium smoke (built client, synthetic same-origin APIs, no external network)", { timeout: 180_000 }, async t => {
  const appPort = await startBuiltWorkbench(t);
  const browser = await chromium.launch({
    executablePath: process.env.AROVA_BROWSER_EXECUTABLE || undefined,
    args: ["--disable-background-networking", "--disable-dev-shm-usage"],
  });
  t.after(() => browser.close());

  await t.test("built Workbench exposes the install manifest and local icons", async t => {
    const { page, url } = await openFixture(t, browser, appPort, 390);
    await page.goto(url);
    const href = await page.locator('head link[rel="manifest"]').getAttribute("href");
    assert.equal(href, "/manifest.webmanifest");
    const apple = await page.locator('head link[rel="apple-touch-icon"]').getAttribute("href");
    assert.equal(apple, "/apple-touch-icon.png");
    const response = await page.request.get(new URL(href, url).href);
    assert.ok(response.ok(), "manifest is served by the built app");
    assert.match(response.headers()["content-type"], /(?:manifest\+json|application\/json)/i);
    const manifest = await response.json();
    assert.equal(manifest.start_url, "/");
    assert.equal(manifest.display, "standalone");
    for (const [path, size] of [["/icon-192.png", 192], ["/icon-512.png", 512], [apple, 180]]) {
      if (path !== apple) assert.ok(manifest.icons.some(icon =>
        icon.src === path && icon.sizes === `${size}x${size}` && icon.type === "image/png"));
      const image = await page.request.get(new URL(path, url).href);
      assert.ok(image.ok(), `${path} is served by the built app`);
      assert.match(image.headers()["content-type"], /^image\/png\b/);
      const bytes = await image.body();
      assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
      assert.equal(bytes.readUInt32BE(16), size);
      assert.equal(bytes.readUInt32BE(20), size);
    }
  });

  await t.test("seat activation waits for a mounted board before deciding which panel to open", async t => {
    const board = boardFixture({ twoSeats: true });
    board.messages.push(message("boot-seat-history", "Desk history on first visit.", { agentId: "desk", teamId: null }));
    const { page, url, requests } = await openFixture(t, browser, appPort, 320, { board });
    let releaseBoard;
    const boardGate = new Promise(resolve => { releaseBoard = resolve; });
    await page.route("**/api/board", async route => {
      if (route.request().method() !== "GET") return route.continue();
      await boardGate;
      await route.fulfill({ json: board });
    });
    try {
      await Promise.all([
        page.waitForRequest(req => new URL(req.url()).pathname === "/api/board" && req.method() === "GET"),
        page.goto(url),
      ]);
      await shown(page.getByRole("status").filter({ hasText: "Opening your workspace" }));
      // Start the helper while the first board response is still withheld.
      const activating = activateSeat(page, "Desk");
      releaseBoard();
      await shown(await activating);
      assert.equal(await page.getByRole("navigation", { name: "Sections" })
        .getByRole("button", { name: "Agents", exact: true }).getAttribute("aria-current"), "page");
      await shown(await activateSeat(page, "Studio"));
      assert.deepEqual(requests, [], "opening and switching seats sends no turn or board mutation");
    } finally {
      releaseBoard();
    }
  });

  await t.test("context budget disclosure renders numeric coverage, not raw metadata or a provider usage claim", async t => {
    const board = boardFixture();
    const subject = { agentId: "desk", teamId: null };
    const bounded = {
      estimatedInput: 620, estimatedOverhead: 31, outputReserve: 128, window: 900,
      keptExchanges: 2, omittedExchanges: 29, orphanReplies: 1,
      earlierRowsNotLoaded: true, lastRequestBodyBytes: 2193,
    };
    const refused = { ...bounded, estimatedInput: 1100, estimatedOverhead: 11, keptExchanges: 0,
      omittedExchanges: 31, lastRequestBodyBytes: null };
    board.messages.push(
      message("context-accepted", "Retained synthetic context answer.", subject, { directContext: { ...bounded, untrusted: "<button>not coverage display</button>" } }),
      { ...message("context-refused", "The direct reply was not sent to the provider.", subject, { directContext: refused }), kind: "provider_error" },
      message("context-untrusted", "Malformed metadata fixture.", subject, { directContext: { ...bounded, estimatedInput: "not numeric metadata display" } }),
      message("context-legacy", "Older reply without a receipt.", subject),
    );
    const { page, url, requests } = await openFixture(t, browser, appPort, 390, { board });
    await page.goto(url);
    await activateSeat(page, "Desk");
    const details = page.locator("details").filter({ has: page.getByText("Context budget", { exact: true }) });
    await shown(details.first());
    assert.equal(await details.count(), 2);
    for (const disclosure of await details.all()) await disclosure.locator("summary").press("Enter");
    const openDetails = page.locator("details[open]").filter({ has: page.getByText("Context budget", { exact: true }) });
    assert.equal(await openDetails.count(), 2);
    const rendered = await Promise.all((await openDetails.all()).map(async disclosure => (await disclosure.innerText()).replace(/\s+/g, " ").trim()));
    assert.deepEqual(rendered.sort(), [
      "Context budget Local estimate: 620 input tokens (including 31 framing) + 128 reserved output; window 900. Prior exchanges: 2 kept, 29 omitted, 1 replies without a loaded question excluded; earlier rows not loaded. 2193 bytes in last direct request body. Not provider token usage.",
      "Context budget Local estimate: 1100 input tokens (including 11 framing) + 128 reserved output; window 900. Prior exchanges: 0 kept, 31 omitted, 1 replies without a loaded question excluded; earlier rows not loaded. no direct request sent. Not provider token usage.",
    ].sort());
    assert.equal(await page.getByRole("button", { name: "not coverage display", exact: true }).count(), 0);
    assert.equal(await page.getByText("not numeric metadata display", { exact: true }).count(), 0);
    assert.equal(requests.length, 0);
  });

  for (const width of [320,1280]) {
    await t.test(`opening and retry reserve a non-interactive shell at ${width}px`, async t => {
      const board = boardFixture();
      const {page,url,requests} = await openFixture(t,browser,appPort,width,{board});
      let reads = 0, release;
      await page.route("**/api/board", async route => {
        if (route.request().method() !== "GET") return route.continue();
        reads++;
        if (reads > 2) return route.fulfill({json:board});
        await new Promise(resolve => { release = resolve; });
        if (reads === 1) await route.fulfill({status:503,json:{error:"synthetic unavailable"}});
        else await route.fulfill({json:board});
      });
      await page.emulateMedia({reducedMotion:"reduce"});
      await page.goto(url);
      const opening = page.getByRole("status").filter({hasText:"Opening your workspace"});
      await shown(opening); assert.equal(await page.getByRole("button").count(),0); await noOverflow(page);
      const mainBefore = await page.getByRole("main").boundingBox(); assert.ok(mainBefore);
      for (let i=0;!release && i<200;i++) await delay(20);
      assert.ok(release,"opening board request started");
      release(); release = undefined;
      await shown(page.getByRole("heading",{name:"Botcrew could not open"}));
      await shown(page.getByRole("main",{name:"Botcrew could not open"}).getByRole("alert").filter({hasText:"The workspace could not be loaded (503)."}));
      await page.getByRole("button",{name:"Try again"}).click();
      await shown(opening); assert.equal(await page.getByRole("button").count(),0);
      for (let i=0;!release && i<200;i++) await delay(20);
      assert.ok(release,"retry board request started");
      release(); await shown(page.getByRole("navigation",{name:"Sections"}));
      const mainAfter = await page.getByRole("main").boundingBox(); assert.ok(mainAfter);
      assert.ok(Math.abs(mainBefore.x-mainAfter.x)<=1 && Math.abs(mainBefore.width-mainAfter.width)<=1,"opening shell preserves main column geometry");
      assert.equal(reads,2); assert.equal(requests.length,0); await noOverflow(page);
    });
  }

  for (const width of [320, 390, 1280]) {
    await t.test(`the workspace directory opens a conversation by keyboard at ${width}px`, async t => {
      const { page, url } = await openFixture(t, browser, appPort, width, { board: boardFixture() });
      await page.goto(url);
      const nav = page.getByRole("navigation", { name: "Sections" });
      const overview = nav.getByRole("button", { name: "Overview", exact: true });
      await shown(overview);
      if (await overview.getAttribute("aria-current") !== "page") await overview.click();
      if (await page.locator("#section-panel.open").count()) await page.getByRole("button", { name: "Collapse panel" }).click();
      const sheet = page.getByRole("main");
      await shown(sheet.getByRole("heading", { name: "Agent directory" }));
      assert.equal(await sheet.locator(".studio-metrics dd").count(), 4);
      assert.equal(await sheet.locator(".overview-page").evaluate(el => getComputedStyle(el).backgroundColor), "rgb(244, 242, 233)", "preserve the deliberate light journal");
      const brand = sheet.locator(".studio-masthead");
      assert.equal(await brand.evaluate(el => getComputedStyle(el).backgroundColor), "rgb(0, 0, 0)", "brand entry card is pure black");
      const art = brand.locator(".studio-crew-art img");
      await art.evaluate(img => img.decode());
      assert.equal(await art.evaluate(img => img.naturalWidth), 1280);
      assert.equal(await art.getAttribute("alt"), "");
      await shown(brand.getByText("Brief → crew → schedule → review · conceptual"));
      const [artRect, brandRect] = await Promise.all([art.boundingBox(), brand.boundingBox()]);
      assert.ok(artRect.width <= brandRect.width && artRect.height <= 220, "compact 3D illustration fits");
      await page.emulateMedia({ reducedMotion: "reduce" });
      assert.equal(await art.evaluate(el => getComputedStyle(el).animationName), "none", "reduced motion disables brand entry animation");
      await noOverflow(page);

      assert.equal(await nav.evaluate(el => getComputedStyle(el).backgroundColor), "rgb(0, 0, 0)");
      assert.equal(await sheet.locator(".sheet-body").evaluate(el => el.scrollTop), 0, "Overview opens at its workspace title");
      if (process.env.BOTCREW_BRAND_SCREENSHOT_DIR && (width === 320 || width === 1280)) {
        await page.screenshot({ path: `${process.env.BOTCREW_BRAND_SCREENSHOT_DIR}/overview-${width}.png`, animations: "disabled" });
      }
      const seat = sheet.getByRole("button", { name: /Desk.*Available/ }).first();
      await seat.focus();
      await seat.press("Enter");
      await shown(sheet.getByRole("textbox", { name: "Message Desk", exact: true }));
      assert.equal(await page.locator(".workbench").evaluate(el => getComputedStyle(el).backgroundColor), "rgb(0, 0, 0)");
      await noOverflow(page);
      const utilities = nav.locator(".rail-foot button");
      assert.equal(await utilities.count(), 3);
      assert.deepEqual(await utilities.locator(".rail-label").allTextContents(), ["Activity", "Panel", "Model setup"]);
      await shown(nav.getByRole("button", { name: "Model setup: no provider configured", exact: true }));
      if (width < 400) {
        const [surface, dock] = await Promise.all([sheet.boundingBox(), nav.boundingBox()]);
        assert.ok(surface.width >= width - 1, "the phone retains its full conversation width");
        assert.ok(dock.y >= surface.y + surface.height - 1, "section controls remain below the work surface");
        const controls = nav.locator(".rail-items button, .rail-foot button");
        assert.equal(await controls.count(), 10);
        for (const control of await controls.all()) {
          const rect = await control.boundingBox();
          assert.ok(rect && rect.x >= 0 && rect.x + rect.width <= width + 1 && rect.y >= dock.y && rect.y + rect.height <= dock.y + dock.height + 1,
            "all ten primary and utility controls are fully visible without panning");
          assert.ok(rect.width >= 44 && rect.height >= 44, "tap targets fit fingers on compact screens");
          const label = control.locator(".rail-label");
          assert.ok(await label.isVisible());
          assert.ok(await label.evaluate(el => parseFloat(getComputedStyle(el).fontSize)) >= 10,
            "nav labels no longer shrink below ten CSS pixels on the narrowest fixture");
          assert.ok(await label.evaluate(el => el.scrollWidth <= el.clientWidth + 1), "label fits its cell");
        }
        await overview.focus();
        for (let i = 0; i < 6; i++) await page.keyboard.press("Tab");
        await focused(page, nav.getByRole("button", { name: "Settings", exact: true }));
        await page.keyboard.press("Tab");
        await focused(page, nav.getByRole("button", { name: "Activity record", exact: true }));
        await page.keyboard.press("Tab");
        const panel = nav.getByRole("button", { name: "Toggle section panel", exact: true });
        await focused(page, panel);
        await page.keyboard.press("Enter");
        await shown(page.locator("#section-panel.open .compact-workspace-name").filter({hasText: "Synthetic workspace"}));
        for (const overlay of [page.locator("#section-panel.open"), page.getByRole("button", {name: "Close section panel", exact: true})]) {
          const bounds = await overlay.boundingBox();
          assert.ok(bounds && Math.abs(bounds.y + bounds.height - dock.y) <= 1,
            `overlay meets dock without covering it or exposing a gap (overlay bottom: ${bounds ? bounds.y + bounds.height : "unavailable"}, dock top: ${dock.y})`);
        }
        for (const control of await controls.all()) {
          assert.equal(await control.evaluate(el => {
            const { x, y, width, height } = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
          }), true, "every dock control receives pointer input while the drawer is open");
        }
        await page.keyboard.press("Escape");
        await focused(page, panel);
        assert.equal(await nav.evaluate(el => el.scrollLeft), 0, "no horizontal navigation pan required");
      } else {
        await shown(nav.getByText("Synthetic workspace", { exact: true }));
        await shown(nav.getByRole("button", { name: "Botcrew overview", exact: true }));
      }
      await nav.getByRole("button", {name: "Model setup: no provider configured", exact: true}).click();
      await shown(sheet.getByRole("heading", {name: "Model providers", exact: true}));
      assert.equal(await nav.getByRole("button", {name: "Settings", exact: true}).getAttribute("aria-current"), "page");
      await noOverflow(page);
    });
  }

  for (const width of [320, 1280]) {
    await t.test(`skip repeated workspace navigation at ${width}px`, async t => {
      const { page, url } = await openFixture(t, browser, appPort, width);
      await page.goto(url);
      await shown(page.getByRole("heading", { name: "Agent directory" }));
      await page.keyboard.press("Tab");
      const shortcut = page.getByRole("link", { name: "Skip to workspace content" });
      await focused(page, shortcut);
      const rect = await shortcut.boundingBox();
      assert.ok(rect.y >= 0 && rect.x >= 0 && rect.x + rect.width <= width, "focused shortcut is visible");
      await page.keyboard.press("Enter");
      await focused(page, page.locator("main.sheet"));
      await page.keyboard.press("Tab");
      assert.ok(await page.locator("main.sheet").evaluate(el => el.contains(document.activeElement)), "Tab continues inside the work area");
      if (width === 320) {
        await page.getByRole("button", { name: "Open the section menu" }).click();
        assert.equal(await shortcut.count(), 0, "shortcut must not lead to inert drawer background");
        await page.keyboard.press("Escape");
        await shown(shortcut);
      }
      await noOverflow(page);
    });
  }

  for (const width of [320, 1280]) {
    await t.test(`sidebar selection groups use native keyboard controls for viewers at ${width}px`, async t => {
      const board = boardFixture({ twoSeats: true });
      board.identity.signedIn.role = "viewer";
      board.teams = [{ id: "fixture-team", name: "Fixture Team", brief: "Synthetic", leadAgentId: "desk", creatorAgentId: null, createdAt: syntheticDate }];
      board.agents[0].teamId = "fixture-team";
      board.agents[1].status = "PAUSED";
      board.overview.activeAgents = 1;
      const { page, url, requests } = await openFixture(t, browser, appPort, width, { board, touch: width === 320 });
      await page.goto(url);
      const nav = page.getByRole("navigation", { name: "Sections" });
      const agentsNav = nav.getByRole("button", { name: "Agents", exact: true });
      await shown(agentsNav);
      await agentsNav.press("Enter");
      const agentsPanel = page.locator('#section-panel[aria-label="The bench panel"]:not([inert])');
      const status = agentsPanel.getByRole("group", { name: "Filter agents by status", exact: true });
      const all = status.getByRole("button", { name: "All, 2", exact: true });
      const active = status.getByRole("button", { name: "Active, 1", exact: true });
      const paused = status.getByRole("button", { name: "Paused, 1", exact: true });
      const desk = agentsPanel.getByRole("button", { name: /Desk/ });
      const studio = agentsPanel.getByRole("button", { name: /Studio/ });
      await shown(desk);
      await shown(studio);
      assert.deepEqual(await Promise.all([all, active, paused].map(control => control.getAttribute("aria-pressed"))), ["true", "false", "false"]);
      assert.equal(await status.getByRole("tab").count(), 0);
      await all.focus();
      await page.keyboard.press("Tab");
      await focused(page, active);
      await page.keyboard.press("Space");
      await focused(page, active);
      await shown(desk);
      await studio.waitFor({ state: "detached" });
      assert.deepEqual(await Promise.all([all, active, paused].map(control => control.getAttribute("aria-pressed"))), ["false", "true", "false"]);
      await page.keyboard.press("Tab");
      await focused(page, paused);
      await page.keyboard.press("Enter");
      await focused(page, paused);
      await shown(studio);
      await desk.waitFor({ state: "detached" });
      assert.deepEqual(await Promise.all([all, active, paused].map(control => control.getAttribute("aria-pressed"))), ["false", "false", "true"]);
      if (await page.locator("#section-panel.open").count()) await page.keyboard.press("Escape");

      await nav.getByRole("button", { name: "Organisation", exact: true }).press("Enter");
      const orgPanel = page.locator('#section-panel[aria-label="Reporting lines panel"]:not([inert])');
      const view = orgPanel.getByRole("group", { name: "Organisation view", exact: true });
      const teams = view.getByRole("button", { name: "Teams, 1", exact: true });
      const bench = view.getByRole("button", { name: "Bench, 1", exact: true });
      const team = orgPanel.getByRole("button", { name: /Fixture Team/ });
      const benchSeat = orgPanel.getByRole("button", { name: /Studio/ });
      await shown(team);
      assert.deepEqual(await Promise.all([teams, bench].map(control => control.getAttribute("aria-pressed"))), ["true", "false"]);
      assert.equal(await view.getByRole("tab").count(), 0);
      await teams.focus();
      await page.keyboard.press("Tab");
      await focused(page, bench);
      await page.keyboard.press("Space");
      await focused(page, bench);
      await shown(benchSeat);
      await team.waitFor({ state: "detached" });
      assert.deepEqual(await Promise.all([teams, bench].map(control => control.getAttribute("aria-pressed"))), ["false", "true"]);
      if (await page.locator("#section-panel.open").count()) await page.keyboard.press("Escape");
      await shown(page.locator("#workspace-main").getByRole("heading", { name: "Bench", exact: true }));
      await noOverflow(page);
      assert.deepEqual(requests, []);
    });
  }

  for (const width of [320, 390, 1440]) {
    await t.test(`automation tabs, complete routine text and safe controls at ${width}px`, async t => {
      const board = boardFixture();
      if (width === 320) board.identity.signedIn.role = "viewer";
      const description = "Review the previous week's open priorities and prepare a detailed summary with outstanding decisions.";
      board.routines = [
        { id: "weekly", agentId: "desk", name: "Weekly review", description, schedule: "Every Friday at 4:00 PM", timezone: "Asia/Kolkata", enabled: false, lastRunAt: null, nextRunAt: null, lastStatus: null, failStreak: 0 },
        { id: "daily", agentId: "desk", name: "Morning briefing", description: "Collect the daily updates.", schedule: "Every day at 8:00 AM", timezone: "Asia/Kolkata", enabled: true, lastRunAt: null, nextRunAt: "2026-01-03T02:30:00Z", lastStatus: "COMPLETED", failStreak: 0 },
      ];
      board.scheduler = { ...board.scheduler, worker: { enabled: false, state: "off", beat: null }, cron: { configured: false, state: "off", beat: null } };
      board.queue.longRunningRuns = 0;
      board.evals.summary = { passRate: null, attempts: 0, passed: 0, failed: 0, scored: 0, skipped: 0, errored: 0, unclassified: 0, medianMs: null };
      const touch = width < 600;
      const { page, url, requests } = await openFixture(t, browser, appPort, width, { board, touch });
      await page.goto(url);
      const sections = page.getByRole("navigation", { name: "Sections" });
      await shown(sections);
      await sections.getByRole("button", { name: "Automations", exact: true }).click();
      if (await page.locator("#section-panel.open").count()) await page.getByRole("button", { name: "Collapse panel" }).click();

      const tabs = page.getByRole("tablist", { name: "Automation sections" });
      const buttons = tabs.getByRole("tab");
      await shown(tabs);
      assert.equal(await buttons.count(), 5);
      // .pane enters at scale(.985). Visibility is not settled geometry: 44 layout pixels
      // can temporarily measure under 44 physical CSS pixels while the rise animation runs.
      await tabs.evaluate(async tabsEl => {
        const pane = tabsEl.closest(".pane");
        if (!pane) throw new Error("Automation tabs have no enclosing pane.");
        const rise = pane.getAnimations().filter(a => a.animationName === "rise");
        let timer;
        try {
          await Promise.race([
            Promise.all([document.fonts.ready, ...rise.map(a => a.finished)]),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Automation fonts or pane animation did not settle.")), 5000); }),
          ]);
        } finally { clearTimeout(timer); }
      });
      const dimensions = await buttons.evaluateAll(els => els.map(el => {
        const r = el.getBoundingClientRect();
        return { tab: el.textContent.trim(), left: r.left, right: r.right, width: r.width, height: r.height, scroll: el.scrollWidth, client: el.clientWidth, viewport: innerWidth };
      }));
      for (const item of dimensions) {
        assert.ok(item.left >= 0 && item.right <= item.viewport + 1, `every tab fits the viewport: ${JSON.stringify(item)}`);
        assert.ok(item.width >= 44 && item.height >= 44 && item.scroll <= item.client + 1, `every label fits its touch target: ${JSON.stringify(item)}`);
      }
      const panel = page.getByRole("tabpanel", { name: /Routines/ });
      const routine = panel.getByRole("article", { name: "Weekly review" });
      await shown(routine);
      const details = routine.getByText(description, { exact: true });
      const schedule = routine.getByText("Every Friday at 4:00 PM · Asia/Kolkata", { exact: true });
      for (const item of [details, schedule]) {
        await shown(item);
        assert.equal(await item.evaluate(el => {
          const s = getComputedStyle(el);
          return s.textOverflow !== "ellipsis" && s.whiteSpace !== "nowrap" && el.scrollWidth <= el.clientWidth + 1;
        }), true, "routine details and schedule remain readable without ellipsis");
      }

      const newRoutine = page.getByRole("button", { name: "New routine", exact: true });
      assert.equal(await newRoutine.evaluate(el => getComputedStyle(el).whiteSpace), "nowrap");
      const actions = [routine.getByRole("button", { name: "Run now: Weekly review" }), routine.getByRole("button", { name: "Resume Weekly review" }), routine.getByRole("button", { name: "Delete Weekly review" })];
      for (const action of actions) {
        await shown(action);
        const rect = await action.boundingBox();
        assert.ok(rect.width >= 43.5 && rect.height >= 43.5, "routine controls meet touch target size");
        assert.equal(await action.isEnabled(), width !== 320);
      }
      assert.equal(await newRoutine.isEnabled(), width !== 320);
      const first = buttons.first();
      const last = tabs.getByRole("tab", { name: "24/7 control room" });
      await first.focus();
      await first.press("End");
      await focused(page, last);
      const room = page.getByRole("tabpanel", { name: "24/7 control room" });
      await shown(room.getByRole("heading", { name: "Built-in worker" }));
      const guideTabs = room.getByRole("tablist", { name: "Deployment guide" });
      const serverGuide = guideTabs.getByRole("tab", { name: "Server or Docker" });
      await serverGuide.focus();
      await serverGuide.press("End");
      await focused(page, guideTabs.getByRole("tab", { name: "Any cron" }));
      await shown(room.getByRole("tabpanel", { name: "Any cron" }));
      await guideTabs.getByRole("tab", { name: "Any cron" }).press("Home");
      await focused(page, serverGuide);
      const githubGuide = guideTabs.getByRole("tab", { name: "GitHub Actions" });
      if (touch) await githubGuide.tap(); else await githubGuide.click();
      await shown(room.getByRole("tabpanel", { name: "GitHub Actions" }));
      await noOverflow(page);
      await last.press("Home");
      await focused(page, first);
      const runs = tabs.getByRole("tab", { name: /Runs/ });
      await first.press("ArrowRight");
      await focused(page, runs);
      await shown(page.getByRole("heading", { name: "No runs yet" }));
      await runs.press("ArrowLeft");
      await focused(page, first);
      await first.press("ArrowLeft");
      await focused(page, last);
      for (const name of [/Goals/, /Evals/, /Routines/]) {
        const tab = tabs.getByRole("tab", { name });
        if (touch) await tab.tap(); else await tab.click();
        assert.equal(await tab.getAttribute("aria-selected"), "true");
        await shown(page.getByRole("tabpanel", { name }));
        await noOverflow(page);
      }
      if (width !== 320) {
        await newRoutine.click();
        const dialog = page.getByRole("dialog", { name: "New routine" });
        await shown(dialog);
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
      }
      assert.deepEqual(requests, [], "navigation, viewer controls and opening a draft cannot start work or mutate a workspace");
    });
  }

  await t.test("run inspector separates recorded eval evidence from unknown verification", async t => {
    const board = boardFixture();
    board.identity.signedIn.role = "viewer";
    board.overview.approvalCheckedAtMs = Date.parse(syntheticDate);
    const terminal = { agentId: "desk", initiator: "person", status: "COMPLETED", startedAt: syntheticDate, completedAt: syntheticDate, summary: "Synthetic record" };
    board.runs = [
      { ...terminal, id: "eval-pass", title: "Fixture eval pass" },
      { ...terminal, id: "ordinary", title: "Fixture without evidence" },
      { ...terminal, id: "skip", title: "Fixture eval skipped", status: "FAILED" },
      { ...terminal, id: "mismatch", title: "Fixture eval mismatch" },
      { ...terminal, id: "poll", title: "Fixture pending refresh", status: "RUNNING", completedAt: null },
      { ...terminal, id: "example", title: "Fixture sample run", summary: "Sample run: Illustrative record" },
    ];
    const step = { runId: "eval-pass", detail: "Synthetic record", createdAt: syntheticDate };
    board.steps = [
      { ...step, id:"s-completed", title:"Recorded admission", status:"COMPLETED" },
      { ...step, id:"s-refused", title:"Recorded refusal", status:"FAILED", detail:"Skipped work: " + "x".repeat(500) },
      { ...step, id:"s-cancelled", title:"Person recorded cancellation", status:"CANCELLED" },
      { ...step, id:"s-legacy", title:"Older step without status" },
      { ...step, id:"s-unclassified", title:"Unclassified step", status:"UNRECOGNIZED_FIXTURE" },
      { ...step, id:"s-other", runId:"example", title:"Illustrative step", status:"COMPLETED" },
    ];
    const evidence = { taskId: "synthetic-task", agentId: "desk", status: "PASS", score: 1, detail: "Synthetic verdict", durationMs: 1, createdAt: syntheticDate };
    board.evals.results = [
      { ...evidence, id: "one", runId: "eval-pass" },
      { ...evidence, id: "two", runId: "skip", status: "SKIPPED", score: 0 },
      { ...evidence, id: "three", runId: "mismatch", agentId: "another-seat" },
    ];
    const { page, url, requests } = await openFixture(t, browser, appPort, 1280, { board });
    await page.clock.install({ time: new Date(syntheticDate) });
    await page.goto(url);
    await page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Automations", exact: true }).click();
    if (await page.locator("#section-panel.open").count()) await page.getByRole("button", { name: "Collapse panel" }).click();
    await page.getByRole("tablist", { name: "Automation sections" }).getByRole("tab", { name: /Runs/ }).click();
    const runPanel = page.getByRole("tabpanel", { name: /Runs/ });
    async function inspect(title, label) {
      await runPanel.getByRole("button", { name: new RegExp(title) }).click();
      const dialog = page.getByRole("dialog", { name: title, exact: true });
      await shown(dialog.getByText(label, { exact: true }));
      return dialog;
    }
    for (const [title, label] of [["Fixture without evidence", "Verification unknown"], ["Fixture eval skipped", "Recorded eval skipped"], ["Fixture eval mismatch", "Verification unknown"]]) {
      const dialog = await inspect(title, label);
      await shown(dialog.getByText(/No matching steps in this recent history/));
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await dialog.waitFor({ state: "detached" });
    }
    const sample = await inspect("Fixture sample run", "Verification unknown");
    const sampleSteps = sample.getByRole("region", {name:"Recent recorded steps"});
    await shown(sampleSteps.getByText("Sample record", {exact:true}));
    assert.equal(await sampleSteps.getByText("Recorded: completed", {exact:true}).count(),0);
    await sample.getByRole("button", {name:"Close", exact:true}).click();
    await sample.waitFor({state:"detached"});
    const current = await inspect("Fixture eval pass", "Recorded eval passed");
    const steps = current.getByRole("region", {name:"Recent recorded steps"});
    await shown(steps.getByText("5 shown", {exact:true}));
    await shown(steps.getByText("Recorded: failed", {exact:true}));
    await shown(steps.getByText("Recorded: completed", {exact:true}));
    await shown(steps.getByText("Recorded: cancelled", {exact:true}));
    assert.equal(await steps.getByText("Recorded status unavailable", {exact:true}).count(),2);
    assert.equal(await steps.getByText("Illustrative step", {exact:true}).count(),0);
    assert.equal(await steps.getByText("UNRECOGNIZED_FIXTURE", {exact:true}).count(),0);
    await shown(steps.getByText(/not independent verification of the work/));
    await page.setViewportSize({width:320,height:850});
    assert.ok(await steps.evaluate(node => node.scrollWidth <= node.clientWidth + 1), "step log wraps long detail at 320px");
    await page.setViewportSize({width:1280,height:850});
    await shown(current.getByText(/does not establish independent verification/));
    // Remove the row from the next bounded board response while the original dialog stays open.
    board.runs = board.runs.filter(r => r.id !== "eval-pass");
    board.steps = board.steps.filter(s => s.runId !== "eval-pass");
    await page.clock.fastForward(5001);
    await shown(current.getByText("Verification unknown", { exact: true }));
    assert.equal(await current.getByText("Recorded eval passed", { exact: true }).count(), 0);
    await shown(steps.getByText(/No matching steps in this recent history/));
    assert.equal(await steps.getByText("Recorded: completed", {exact:true}).count(),0);
    assert.deepEqual(requests, [], "inspecting recorded evidence cannot mutate state or run a model");
  });

  await t.test("due and upcoming routine labels use the last server observation, not a skewed client clock", async t => {
    const board = boardFixture();
    board.routines = ["Past check", "Future check"].map((name, i) => ({ id: `routine-${i}`, agentId: "desk", name, description: "Fixture", schedule: "Every day at 8:00 AM", timezone: "UTC", enabled: true, lastRunAt: null, nextRunAt: i ? "2026-01-02T12:10:00Z" : "2026-01-02T11:50:00Z", lastStatus: null, failStreak: 0 }));
    const { page, url, requests } = await openFixture(t, browser, appPort, 1280, { board });
    await page.clock.install({ time: new Date("2026-02-01T12:00:00Z") });
    await page.goto(url);
    const toggle = page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Activity record", exact: true });
    if (await toggle.getAttribute("aria-pressed") !== "true") await toggle.click();
    await shown(page.getByText("Past check is due", { exact: true }));
    const upcoming = page.locator(".board-sec").filter({ has: page.getByText("Upcoming", { exact: true }) });
    await shown(upcoming.getByText("Future check", { exact: true }));
    assert.match(await upcoming.textContent(), /in 10m/);
    assert.equal(requests.length, 0);
  });

  await t.test("imported skill has an explicit full-text, workspace-wide revision review before activation", async t => {
    const board = boardFixture();
    const instructions = "Read the entire synthetic instruction. ".repeat(7) + "Last review marker.";
    const markdown = "---\nname: review-test\nallowed-tools: calc\n---\n" + instructions;
    const row = { id: "skill-local", scope: "org", teamId: null, agentId: null, name: "review-test", slug: "review-test", description: "", status: "draft", instructions, toolGrants: [], currentVersion: 1, versions: 1, uses: 0, lastUsedAt: null, sourceRunId: null, createdBy: "Synthetic owner", createdAt: syntheticDate, updatedAt: syntheticDate };
    const { page, url, requests } = await openFixture(t, browser, appPort, 1280, { board, onAction: (_req, res, body) => {
      if (body.action === "importSkill") { assert.deepEqual(body, { action: "importSkill", markdown }); board.skills = [row]; }
      else { assert.deepEqual(body, { action: "activateSkill", skillId: row.id, expectedVersion: 1 }); row.status = "active"; }
      return json(res, { ok: true, board });
    } });
    await page.goto(url);
    await page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Integrations", exact: true }).click();
    await page.locator("#section-panel").getByRole("button", { name: /Skills/ }).click();
    await page.getByText("Import SKILL.md", { exact: true }).click();
    await page.getByLabel("Paste skill Markdown").fill(markdown);
    await page.getByRole("button", { name: "Import as draft" }).click();
    const review = page.getByText("Review draft v1", { exact: true });
    await shown(review);
    const publish = page.getByRole("button", { name: "Activate reviewed version" });
    assert.equal(await publish.count(), 0, "publishing control is not exposed before expanding review");
    await review.click();
    await shown(page.locator("pre").filter({ hasText: "Last review marker." }));
    await shown(page.getByText("Activating publishes these instructions to every seat in this workspace. Tool grants: none."));
    assert.equal(requests.length, 1, "opening the review must not publish anything");
    await publish.click();
    await shown(page.getByRole("button", { name: "Unpublish" }));
    assert.equal(requests.length, 2);
  });

  await t.test("a viewer compares skill snapshots across pages, without modifying or executing them", async t => {
    const board = boardFixture();
    const skill = { id:"11111111-1111-4111-8111-111111111113", name:"Revision fixture", scope:"org", instructions:"Current", description:"", status:"active", currentVersion:3, versions:3, uses:0, toolGrants:[], referenceCount:0 };
    board.skills = [skill];
    if (board.identity.signedIn) board.identity.signedIn.role = "viewer";
    const { page, url, requests } = await openFixture(t, browser, appPort, 1280, { board });
    const urls = [];
    const literal = "<button>not an action</button>";
    let refuse = false;
    await page.route("**/api/skills/history?**", async route => {
      const p = new URL(route.request().url()).searchParams;
      assert.equal(route.request().method(),"GET"); assert.equal(p.get("workspace"),board.workspace.id); assert.equal(p.get("skill"),skill.id);
      urls.push(p.toString());
      if (refuse) return route.fulfill({ status:403, json:{error:"Unavailable"} });
      let result;
      if (p.has("left")) {
        assert.equal(p.get("left"),"1"); assert.equal(p.get("right"),"3");
        result = {comparison:[{version:1,instructions:"Shared line\n"+literal+"x".repeat(400),declaredGrants:{labels:["calc"],omitted:1},referenceDocuments:[{name:"guide.md",bytes:13}]},{version:3,instructions:"Shared line\nPlain revision three.",declaredGrants:{labels:["web_fetch"],omitted:0},referenceDocuments:[]}]};
      } else if (p.has("before")) {
        assert.equal(p.get("before"),"2");
        result = {revisions:[{version:1,createdAt:syntheticDate}],nextBefore:null};
      } else result = {revisions:[{version:3,createdAt:syntheticDate},{version:2,createdAt:syntheticDate}],nextBefore:2};
      await route.fulfill({ json:{skillId:skill.id,...result} });
    });
    await page.goto(url);
    await page.getByRole("navigation",{name:"Sections"}).getByRole("button",{name:"Integrations", exact:true}).click();
    await page.locator("#section-panel").getByRole("button",{name:/Skills/}).click();
    const trigger = page.getByRole("button",{name:"View revision history"});
    assert.equal(urls.length,0); await trigger.click();
    const dialog = page.getByRole("dialog",{name:skill.name});
    const history = dialog.getByRole("region",{name:"Skill revision history"});
    await focused(page,dialog.getByRole("button",{name:"Close history"}));
    const baseline = history.getByRole("combobox",{name:"Baseline version"});
    const target = history.getByRole("combobox",{name:"Compare with version"});
    const compare = history.getByRole("button",{name:"Compare revisions"});
    await shown(baseline); assert.equal(await baseline.inputValue(),"2"); assert.equal(await target.inputValue(),"3");
    assert.equal(urls.length,1,"suggested pair must not read snapshots");
    await history.getByRole("button",{name:"Older revisions"}).click();
    await shown(history.getByText("Showing v1",{exact:true})); assert.equal(await target.inputValue(),"3");
    await baseline.selectOption("3"); assert.ok(await compare.isDisabled());
    await baseline.selectOption("1"); assert.equal(urls.length,2);
    await compare.click();
    await shown(history.getByText("First difference at line 2",{exact:true}));
    await shown(history.getByText("Shown labels differ")); await shown(history.getByText("Names or sizes differ"));
    await shown(history.locator("pre").filter({hasText:literal})); assert.equal(await page.getByRole("button",{name:"not an action"}).count(),0);
    await shown(history.getByText("1 unrecognized entry omitted."));
    await shown(history.getByText("guide.md · 13 bytes")); await shown(history.getByText("No reference documents."));
    assert.equal(await history.getByRole("link").count(),0);
    // The comparison is a work surface, not a flex item squeezed into a row's action strip.
    for (const width of [320,1280]) {
      await page.setViewportSize({width,height:850});
      assert.ok(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth + 1 && d.getBoundingClientRect().right <= window.innerWidth + 1));
    }
    refuse = true; await compare.click(); await shown(history.getByRole("alert"));
    assert.equal(await history.locator("pre").count(),0); assert.equal(await baseline.count(),0);
    refuse = false; await history.getByRole("button",{name:"Refresh history"}).click(); await shown(baseline);
    await page.keyboard.press("Escape"); await focused(page,trigger); assert.equal(await dialog.count(),0);
    assert.deepEqual([urls.length,requests.length],[5,0]);
  });

  await t.test("owners and viewers can inspect current skill instructions without creating a revision", async t => {
    for (const role of ["owner", "viewer"]) {
      const board = boardFixture();
      board.identity.signedIn.role = role;
      board.overview.approvalCheckedAtMs = Date.parse(syntheticDate);
      // An already recorded in-flight run enables the real read-only board polling cadence.
      if (role === "owner") board.runs = [{ id:"fixture-poll", agentId:"desk", initiator:"person", title:"Fixture board refresh", status:"RUNNING", startedAt:syntheticDate, completedAt:null, summary:"Synthetic in-flight record" }];
      const literal = "Long synthetic instructions " + "x".repeat(500) + "\n<button>not an action</button>";
      const skill = { id:"11111111-1111-4111-8111-111111111118", name:"Fixture current instructions", scope:"team", instructions:literal, description:"Stored description", status:"active", currentVersion:1, versions:1, uses:0, toolGrants:["calc"], referenceCount:0 };
      const sibling = { ...skill, id:"11111111-1111-4111-8111-111111111119", name:"Another fixture skill", instructions:"Distinct skill marker" };
      board.skills = [skill, sibling];
      const { page, url, requests } = await openFixture(t, browser, appPort, 1280, { board });
      await page.clock.install({ time: new Date(syntheticDate) });
      await page.goto(url);
      await page.getByRole("navigation", {name:"Sections"}).getByRole("button", {name:"Integrations", exact:true}).click();
      await page.locator("#section-panel").getByRole("button", {name:/Skills/}).click();
      await shown(page.getByText(/In-place instruction editing is not available here/));
      const row = page.locator(".tool-surface:visible .row").filter({has:page.getByText(skill.name,{exact:true})});
      assert.equal(await row.getByRole("button",{name:"Edit",exact:true}).count(),0,"an edit control must not resubmit stored instructions");
      const open = row.getByRole("button",{name:"View instructions",exact:true});
      const dialog = page.getByRole("dialog",{name:skill.name,exact:true});
      await open.click();
      const close = dialog.getByRole("button",{name:"Close instructions",exact:true});
      await focused(page,close);
      const text = dialog.locator('pre[aria-label="Instructions for v1"]');
      await shown(text); assert.equal(await text.textContent(), literal);
      await shown(dialog.getByText("Version 1",{exact:true}));
      await shown(dialog.getByText("Team",{exact:true}));
      await shown(dialog.getByText("calc",{exact:true}));
      await shown(dialog.getByText(/Stored labels do not establish effective access/));
      assert.equal(await dialog.getByRole("button",{name:"not an action"}).count(),0);
      assert.equal(await dialog.getByText("Distinct skill marker",{exact:true}).count(),0);
      assert.equal(await dialog.getByRole("button").count(),1,"read-only dialog has no save or activation action");
      await page.setViewportSize({width:320,height:850});
      assert.ok(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth + 1 && d.getBoundingClientRect().right <= window.innerWidth + 1));
      await page.setViewportSize({width:1280,height:850});
      await page.keyboard.press("Escape");
      await focused(page,open);
      if (role === "owner") {
        // A refreshed revision must not leave the old opened instructions on screen.
        await open.click(); await shown(text);
        skill.currentVersion = 2; skill.versions = 2; skill.instructions = "Updated synthetic instructions";
        await page.clock.fastForward(5001);
        await dialog.waitFor({state:"detached"});
        await open.click();
        await shown(dialog.getByText("Version 2",{exact:true}));
        assert.equal(await dialog.locator("pre").textContent(),"Updated synthetic instructions");
        assert.equal(await dialog.getByText(literal,{exact:true}).count(),0);
        // Current-session loss clears the previously authorized loaded snapshot.
        await page.route("**/api/board", async route => {
          assert.equal(route.request().method(),"GET");
          await route.fulfill({status:401,json:{code:"SIGN_IN_REQUIRED", providers:[], error:"Sign in."}});
        });
        await page.clock.fastForward(5001);
        await shown(page.getByRole("heading",{name:"Sign in to Botcrew",exact:true}));
        assert.equal(await dialog.count(),0);
        assert.equal(await page.getByText("Updated synthetic instructions",{exact:true}).count(),0);
      }
      assert.deepEqual(requests, [], "viewing instructions cannot create a revision or activate a skill");
    }
  });

  await t.test("selected local reference documents are reviewed on demand and never fetched from their embedded links", async t => {
    const board = boardFixture();
    const skill = { id:"11111111-1111-4111-8111-111111111112", name:"Private handbook", scope:"org", description:"", instructions:"Use this reviewed shape.", status:"draft", currentVersion:1, versions:1, uses:0, toolGrants:[], referenceCount:0 };
    const files = [{ name:"handbook.md", text:"Literal [external](https://fixture.invalid) <b>no markup</b>" }];
    board.skills = [skill];
    const { page, url, requests } = await openFixture(t, browser, appPort, 1280, { board, onAction: (_req, res, body) => {
      if (body.action === "setSkillReferences") {
        assert.deepEqual(body, { action:"setSkillReferences", skillId:skill.id, expectedVersion:1, files });
        skill.currentVersion=2; skill.versions=2; skill.referenceCount=1;
      } else { assert.deepEqual(body,{action:"activateSkill",skillId:skill.id,expectedVersion:2}); skill.status="active"; }
      return json(res,{ok:true,board});
    } });
    let detailReads=0;
    await page.route("**/api/skills/references?**", async route => {
      const p=new URL(route.request().url()).searchParams;
      assert.deepEqual([p.get("workspace"),p.get("skill"),p.get("version")],[board.workspace.id,skill.id,"2"]);
      detailReads++;
      await route.fulfill({json:{skillId:skill.id,version:2,files}});
    });
    await page.goto(url);
    await page.getByRole("navigation",{name:"Sections"}).getByRole("button",{name:"Integrations",exact:true}).click();
    await page.locator("#section-panel").getByRole("button",{name:/Skills/}).click();
    await page.getByText("Review draft v1",{exact:true}).click();
    await page.getByText("Edit reference documents",{exact:true}).click();
    await page.getByLabel("Add documents").setInputFiles({name:files[0].name,mimeType:"text/markdown",buffer:Buffer.from(files[0].text)});
    await page.getByRole("button",{name:"Save reference revision"}).click();
    await page.getByText("Review draft v2",{exact:true}).click();
    const publish=page.getByRole("button",{name:"Activate reviewed version"});
    assert.equal(detailReads,0);
    assert.equal(await publish.isEnabled(),false);
    await page.getByRole("button",{name:"Read 1 reference document(s)"}).click();
    await shown(page.getByText(files[0].text,{exact:true}));
    assert.equal(await page.getByRole("link",{name:"external",exact:true}).count(),0);
    await publish.click();
    await shown(page.getByRole("button",{name:"Unpublish"}));
    assert.deepEqual([detailReads,requests.length],[1,2]);
  });

  await t.test("adaptive polling cadence, visibility and decision fencing", async t => {
    const board = boardFixture();
    const { page, url } = await openFixture(t, browser, appPort, 1280, { board });
    await assertBoardPolling(page, url, board);
  });

  for (const [kind, status] of [["seat", 200], ["team", 401]]) {
    await t.test(`pre-turn board refresh cannot replace a completed ${kind} turn (${status})`, async t => {
      const board = boardFixture();
      if (kind === "team") {
        board.teams = [{ id: "fixtures", name: "Fixture Team", brief: "Synthetic", leadAgentId: "desk", creatorAgentId: null, createdAt: syntheticDate }];
        board.agents[0].teamId = "fixtures";
        board.agents[0].provider = "fixture";
        board.profiles = [{ name: "fixture", label: "Synthetic model", model: "fixture", configured: true, builtIn: false, maxContextTokens: 8192, modelPinned: true }];
        board.modelConfigured = true;
        board.providers = { fixture: true };
      }
      const stale = structuredClone(board);
      const { page, url, requests } = await openFixture(t, browser, appPort, 1280, { board, onAction: (_, res, body) => {
        assert.equal(body.action, kind === "seat" ? "sendMessage" : "briefOrg");
        const subject = kind === "seat" ? { agentId: "desk", teamId: null } : { agentId: null, teamId: "fixtures" };
        board.messages.push(message("finished-answer", "Completed reply survives refresh.", subject));
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
        sendFrame(res, { type: "end", board });
        res.end();
      } });
      await page.goto(url);
      const nav = page.getByRole("navigation", { name: "Sections" });
      const toggle = nav.getByRole("button", { name: "Activity record", exact: true });
      if (await toggle.getAttribute("aria-pressed") !== "true") await toggle.click();
      await nav.getByRole("button", { name: "Agents", exact: true }).click();
      const composer = kind === "seat" ? await activateSeat(page, "Desk") : page.getByRole("textbox", { name: "Brief Desk", exact: true });
      if (kind === "team") await page.getByRole("button", { name: "Open the Fixture Team channel" }).click();
      // Hold a snapshot taken before the turn until the terminal board has rendered.
      let release;
      const held = new Promise(resolve => { release = resolve; });
      let began;
      const requested = new Promise(resolve => { began = resolve; });
      await page.route("**/api/board", async route => {
        if (route.request().method() !== "GET") return route.fallback();
        began(); await held;
        return route.fulfill({ status, json: status === 401 ? { code: "SIGN_IN_REQUIRED", providers: [] } : stale });
      });
      await page.getByRole("button", { name: "Refresh activity" }).click();
      await requested;
      await composer.fill("Synthetic finished turn.");
      await page.getByRole("button", { name: kind === "seat" ? "Send message" : "Brief the organisation", exact: true }).press("Enter");
      const answer = page.getByText("Completed reply survives refresh.", { exact: true });
      await shown(answer);
      assert.equal(requests.length, 1);
      const responded = page.waitForResponse(r => r.request().method() === "GET" && r.url().endsWith("/api/board"));
      // Wait for both fetch resolution and JSON/React processing, not just for request dispatch.
      release(); await (await responded).finished();
      await page.waitForTimeout(350);
      assert.equal(await answer.isVisible(), true);
      assert.equal(await page.getByRole("heading", { name: "Sign in to Botcrew" }).count(), 0);
    });
  }

  for (const role of ["viewer", "owner"]) {
    await t.test(`saved history search, paging, exact older record, role and context fence (${role})`, async t => {
      const board = boardFixture({ twoSeats: true });
      board.identity.signedIn.role = role;
      const id = board.agents[0].id = "22222222-2222-4222-8222-222222222222";
      board.agents[1].id = "33333333-3333-4333-8333-333333333333";
      const recordId = "44444444-4444-4444-8444-444444444444";
      const cursor = "55555555-5555-4555-8555-555555555555";
      const { page, url, requests } = await openFixture(t, browser, appPort, role === "viewer" ? 390 : 1280, { board });
      let delayed;
      let seen;
      const pending = new Promise(resolve => { seen = resolve; });
      const pause = new Promise(resolve => { delayed = resolve; });
      let delayPreview = false, sawPreview, releasePreview, missingPreview = false;
      const previewPending = new Promise(resolve => { sawPreview = resolve; });
      const previewPause = new Promise(resolve => { releasePreview = resolve; });
      const read = [];
      await page.route("**/api/history/search", async route => {
        const request = route.request();
        assert.equal(request.method(), "POST");
        assert.equal(request.headers()["x-arova-workspace"], board.workspace.id);
        assert.match(request.headers()["content-type"], /^application\/x-www-form-urlencoded/);
        const input = Object.fromEntries(new URLSearchParams(request.postData()));
        read.push(input); assert.equal(input.kind, "seat"); assert.equal(input.subjectId, id);
        if (input.view === "artifact") {
          assert.equal(input.recordId, recordId);
          assert.ok(["markdown", "json"].includes(input.format));
          return route.fulfill({ json: { workspaceId: board.workspace.id, kind: "seat", subjectId: id, recordId, format: input.format, artifact: input.format === "json" ? '{"id":90071992547409931234}' : "Complete synthetic answer" } });
        }
        if (input.view === "handoff") {
          return route.fulfill({ json: { workspaceId: board.workspace.id, kind: "seat", subjectId: id, handoff: "Recent conversation\n\nSynthetic saved message\n" } });
        }
        if (input.q === "late reply") {
          seen(); await pause;
          return route.fulfill({ json: { workspaceId: board.workspace.id, matches: [{ id: recordId, author: "Assistant", createdAt: syntheticDate, snippet: "Old context must not appear" }], scanned: 1, next: null } }).catch(() => {});
        }
        if (input.q === "scope mismatch") return route.fulfill({ json: { workspaceId: "foreign", matches: [{ id: recordId, author: "Assistant", createdAt: syntheticDate, snippet: "Foreign result" }], scanned: 1, next: null } });
        if (input.recordId) {
          assert.equal(input.recordId, recordId);
          if (delayPreview) { sawPreview(); await previewPause; }
          if (missingPreview) return route.fulfill({ json: { workspaceId: board.workspace.id, record: null } });
          return route.fulfill({ json: { workspaceId: board.workspace.id, record: { id: recordId, createdAt: syntheticDate, author: "Assistant", formats: "markdown+json", text: input.offset === "8192" ? "Later saved chunk" : "Older stored answer — outside the loaded window", nextOffset: input.offset === "8192" ? null : 8192 } } });
        }
        assert.equal(input.q, "needle & literal");
        return route.fulfill({ json: { workspaceId: board.workspace.id, matches: input.beforeId === cursor ? [{ id: recordId, author: "Assistant", createdAt: syntheticDate, snippet: "A match in older saved history" }] : [], scanned: input.beforeId ? 1 : 64, next: input.beforeId ? null : cursor } });
      });
      await page.goto(url);
      await page.getByRole("navigation", { name: "Sections" }).waitFor();
      const nav = page.getByRole("navigation", { name: "Sections" });
      const menu = page.getByRole("button", { name: "Open the section menu" });
      if (await menu.isVisible() && await menu.getAttribute("aria-expanded") !== "true") await menu.click();
      await nav.getByRole("button", { name: "Agents", exact: true }).click();
      await page.locator("#section-panel").getByRole("button", { name: /Desk/ }).first().click();
      const composer = page.getByRole("textbox", { name: "Message Desk", exact: true });
      if (role === "owner") await composer.fill("Unsent draft must survive");
      await page.getByText("Conversation history", { exact: true }).click();
      const query = page.getByRole("textbox", { name: "Search saved history" });
      await query.fill("needle & literal"); await query.press("Enter");
      await shown(page.getByText("No matches in this page of saved records.", { exact: true }));
      await page.getByRole("button", { name: "Search earlier records" }).click();
      await shown(page.getByText("A match in older saved history", { exact: true }));
      const hit = page.getByRole("button", { name: /Open saved record/ });
      await hit.focus(); await hit.press("Enter");
      await shown(page.getByText("Older stored answer — outside the loaded window", { exact: true }));
      const preview = page.getByRole("region", { name: "Selected saved record" });
      await preview.locator("h3:focus").waitFor();
      const next = preview.getByRole("button", { name: "Read next portion" });
      await next.focus(); await next.press("Enter");
      await shown(page.getByText("Later saved chunk", { exact: true }));
      await preview.locator("h3:focus").waitFor();
      assert.equal(read.length, 4);
      for (const [action, format, filename, expected] of [
        ["Download answer (.md)", "markdown", "answer.md", "Complete synthetic answer"],
        ["Download JSON (.json)", "json", "answer.json", '{"id":90071992547409931234}'],
      ]) {
        const event = page.waitForEvent("download");
        await page.getByRole("button", { name: action, exact: true }).click();
        const file = await event;
        assert.equal(file.suggestedFilename(), filename);
        assert.equal(await file.failure(), null);
        const stream = await file.createReadStream(); const chunks = [];
        for await (const chunk of stream) chunks.push(chunk);
        assert.equal(Buffer.concat(chunks).toString("utf8"), expected);
        assert.deepEqual(read.at(-1), { kind: "seat", subjectId: id, view: "artifact", recordId, format });
      }
      const downloadEvent = page.waitForEvent("download");
      await page.getByRole("button", { name: "Download recent messages (.txt)", exact: true }).click();
      const download = await downloadEvent;
      assert.equal(download.suggestedFilename(), "recent-conversation.txt");
      assert.equal(await download.failure(), null);
      assert.deepEqual(read.at(-1), { kind: "seat", subjectId: id, view: "handoff" });
      assert.equal(requests.length, 0, "history search cannot issue board mutations");
      const close = preview.getByRole("button", { name: "Close saved record" });
      await close.focus(); await close.press("Escape");
      assert.equal(await preview.count(), 0);
      assert.ok(await hit.evaluate(el => el === document.activeElement));

      // A slow fresh read must not move someone who has already navigated away
      // from the opening result; unavailable records return focus to the query.
      delayPreview = true;
      await hit.press("Enter");
      await previewPending;
      assert.ok(await hit.evaluate(el => el === document.activeElement));
      assert.equal(await hit.getAttribute("aria-disabled"), "true");
      await query.focus(); releasePreview();
      await shown(page.getByText("Older stored answer — outside the loaded window", { exact: true }));
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.ok(await query.evaluate(el => el === document.activeElement));
      await close.click();
      assert.ok(await hit.evaluate(el => el === document.activeElement));
      delayPreview = false; missingPreview = true;
      await hit.press("Enter");
      await shown(page.getByText("This saved record is no longer available.", { exact: true }));
      assert.equal(await preview.count(), 0);
      assert.ok(await query.evaluate(el => el === document.activeElement));

      if (role === "owner") assert.equal(await composer.inputValue(), "Unsent draft must survive");
      await query.fill("scope mismatch"); await query.press("Enter");
      await shown(page.getByText("Saved history could not be read. Refresh or try again.", { exact: true }));
      assert.equal(await page.getByText("Foreign result").count(), 0);
      await query.fill("late reply"); await query.press("Enter"); await pending;
      if (await menu.isVisible() && await menu.getAttribute("aria-expanded") !== "true") await menu.click();
      await page.locator("#section-panel").getByRole("button", { name: /Studio/ }).first().click();
      delayed();
      await page.getByText("Conversation history", { exact: true }).click();
      assert.equal(await page.getByRole("textbox", { name: "Search saved history" }).inputValue(), "");
      assert.equal(await page.getByText("Old context must not appear").count(), 0);
      await noOverflow(page);
    });
  }

  await t.test("saved history search stays in the selected organisation", async t => {
    const board = boardFixture();
    const teamId = "66666666-6666-4666-8666-666666666666";
    board.teams = [{ id: teamId, name: "Fixture Team", brief: "Synthetic", leadAgentId: "desk", creatorAgentId: null, createdAt: syntheticDate }];
    board.agents[0].teamId = teamId;
    const { page, url, requests } = await openFixture(t, browser, appPort, 1280, { board });
    await page.route("**/api/history/search", async route => {
      assert.equal(route.request().headers()["x-arova-workspace"], board.workspace.id);
      assert.deepEqual(Object.fromEntries(new URLSearchParams(route.request().postData())), { kind: "team", subjectId: teamId, q: "fixture" });
      await route.fulfill({ json: { workspaceId: board.workspace.id, matches: [], scanned: 0, next: null } });
    });
    await page.goto(url);
    await page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Agents", exact: true }).click();
    await page.getByRole("button", { name: "Open the Fixture Team channel" }).click();
    await page.getByText("Conversation history", { exact: true }).click();
    const query = page.getByRole("textbox", { name: "Search saved history" });
    await query.fill("fixture"); await query.press("Enter");
    await shown(page.getByText("No matches in this page of saved records.", { exact: true }));
    assert.equal(requests.length, 0);
  });

  await t.test("viewer searches across conversations and reads a matching team record without a mutation", async t => {
    const board = boardFixture(); board.identity.signedIn.role = "viewer";
    const { page, url, requests } = await openFixture(t, browser, appPort, 1280, { board });
    await assertWorkspaceHistoryDiscovery(page, url, board);
    assert.deepEqual(requests, []);
  });

  await t.test("viewer reads recorded run outcomes and exact source without starting work", async t => {
    const board = boardFixture(); board.identity.signedIn.role = "viewer";
    // The keyboard path passes through AlwaysOn. Use its actual DriverState contract.
    board.scheduler = { ...board.scheduler, worker: { enabled: false, state: "off", beat: null }, cron: { configured: false, state: "off", beat: null } };
    const { page, url, requests } = await openFixture(t, browser, appPort, 1280, { board });
    await assertRunHistoryReview(page, url, board);
    assert.deepEqual(requests, [], "run history review cannot issue board mutations");
  });

  await t.test("research edit and source state reset on a different project", async t => {
    const board = boardFixture();
    board.research.projects = ["First", "Second"].map((name, i) => ({ id: `project-${i}`, name, question: `${name} question`, status: "ACTIVE", agentId: null, teamId: null, createdAt: syntheticDate, updatedAt: syntheticDate, sourceCount: 0, findingCount: 0 }));
    const { page, url, requests } = await openFixture(t, browser, appPort, 1280, { board });
    await page.goto(url);
    await page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Research", exact: true }).click();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.locator("#rp-name").fill("Unsent first-project edit");
    await page.locator("#src-url").fill("https://example.invalid/first");
    await page.locator("#section-panel").getByRole("button", { name: /Second/ }).click();
    assert.equal(await page.locator("#rp-name").count(), 0);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    assert.equal(await page.locator("#rp-name").inputValue(), "Second");
    assert.equal(await page.locator("#src-url").inputValue(), "");
    assert.equal(requests.length, 0);
  });

  await t.test("default site policy explains disabled dictation without requesting a microphone", async t => {
    const { page, url, requests } = await openFixture(t, browser, appPort, 390);
    await page.addInitScript(() => {
      window.fixtureMicRequests = 0;
      Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia() {
        window.fixtureMicRequests++;
        throw Error("default policy must not start capture");
      } } });
    });
    const response = await page.goto(url);
    assert.match(response.headers()["permissions-policy"] ?? "", /microphone=\(\)/);
    const composer = await activateSeat(page, "Desk");
    const start = page.getByRole("button", { name: "Start dictation", exact: true });
    await shown(start);
    const reason = page.locator("#dictation-unavailable");
    await shown(reason);
    assert.match(await reason.textContent(), /policy blocks microphone/);
    assert.equal(await start.getAttribute("aria-describedby"), "dictation-unavailable");
    assert.equal(await start.isDisabled(), true);
    await start.evaluate(button => button.click());
    await composer.fill("Typing still works");
    assert.equal(await composer.inputValue(), "Typing still works");
    assert.equal(await page.evaluate(() => window.fixtureMicRequests), 0);
    assert.equal(requests.length, 0);
  });

  await t.test("conversation change stops synthetic microphone and preserves unsent draft", async t => {
    const board = boardFixture({ twoSeats: true });
    const { page, url, requests } = await openFixture(t, browser, appPort, 1280, { board });
    await page.addInitScript(() => {
      // Simulate an allowed effective policy and devices in this fixture only.
      // The server still returns its original deny policy; no real media API is used.
      Object.defineProperty(document, "permissionsPolicy", { configurable: true, value: {
        allowsFeature: name => name === "microphone" && window.fixtureMicAllowed,
      } });
      window.fixtureMicAllowed = true;
      window.fixtureMicrophone = { requested: 0, stopped: 0, started: 0 };
      Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => { window.fixtureMicrophone.requested++; return { getTracks: () => [{ stop: () => { window.fixtureMicrophone.stopped++; } }] }; } } });
      window.MediaRecorder = class {
        state = "inactive";
        start() { this.state = "recording"; window.fixtureMicrophone.started++; }
        stop() { this.state = "inactive"; this.onstop?.(); }
      };
    });
    await page.goto(url);
    const composer = await activateSeat(page, "Desk");
    await composer.fill("Draft preserved across seats");
    const start = page.getByRole("button", { name: "Start dictation", exact: true });
    await start.evaluate(button => {
      window.fixtureMicAllowed = false;
      button.click(); // policy changed after render; explicit Start rechecks it
      window.fixtureMicAllowed = true;
    });
    await shown(page.locator(".toast").getByText("This site's permissions policy blocks microphone dictation. You can still type a message.", { exact: true }));
    assert.equal(await page.evaluate(() => window.fixtureMicrophone.requested), 0);
    assert.equal(await page.evaluate(() => window.fixtureMicrophone.started), 0);
    await start.click();
    await page.waitForFunction(() => window.fixtureMicrophone.started === 1);
    await activateSeat(page, "Studio");
    await page.waitForFunction(() => window.fixtureMicrophone.stopped === 1);
    await activateSeat(page, "Desk");
    assert.equal(await composer.inputValue(), "Draft preserved across seats");
    assert.equal(await page.getByTitle("Stop dictation").count(), 0);
    assert.equal(requests.length, 0);
  });

  await t.test("sign-in redirect notice survives hydration, then is removed from the URL", async t => {
    const { page, url, requests } = await openFixture(t, browser, appPort, 1280, { signIn: true });
    const detail = "This synthetic identity was refused.";
    await page.goto(`${url}?auth=${encodeURIComponent(detail)}`);
    await shown(page.getByRole("heading", { name: "Sign in to Botcrew" }));
    await shown(page.getByText(detail, { exact: true }));
    await page.waitForURL(url);
    assert.equal(requests.length, 0);
  });

  await t.test("initial board restores only a valid remembered seat; first visit stays on Overview", async t => {
    const board = boardFixture({ twoSeats: true });
    const { page, url, requests } = await openFixture(t, browser, appPort, 1280, { board });
    await page.addInitScript(() => { localStorage.setItem("arova.lastAgent", location.search.includes("foreign") ? "not-a-seat-in-this-workspace" : "studio"); });
    await page.goto(url);
    await shown(page.getByRole("textbox", { name: "Message Studio", exact: true }));
    assert.equal(await page.getByRole("textbox", { name: "Message Desk", exact: true }).count(), 0);
    // A saved ID from another workspace, not present in this board, is ignored.
    await page.goto(`${url}?foreign=1`);
    await shown(page.getByRole("heading", { name: "Overview", exact: true }).first());
    assert.equal(requests.length, 0);
  });

  await t.test("initial board failure releases its read and manual retry opens the workspace", async t => {
    const board = boardFixture();
    const { page, url, requests } = await openFixture(t, browser, appPort, 1280, { board });
    let reads = 0;
    await page.route("**/api/board", route => {
      assert.equal(route.request().method(), "GET");
      return ++reads === 1 ? route.fulfill({ status: 503, json: { error: "Fixture unavailable" } }) : route.fulfill({ json: board });
    });
    await page.goto(url);
    await shown(page.getByText("Botcrew could not open", { exact: true }));
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await shown(page.getByRole("navigation", { name: "Sections" }));
    assert.equal(reads, 2);
    assert.equal(requests.length, 0);
  });

  await t.test("stored organisation proposal renders without side effects and passes its scoped decision only on click", async t => {
    const board = boardFixture();
    const members = [{ name: "Fixture adviser", role: "Adviser", instructions: "Synthetic only", reportsTo: null }];
    board.messages.push({ ...message("proposal", "Proposed organisation", { agentId: "desk", teamId: null }, { agents: members, team: "Fixture Org", brief: "Synthetic brief" }), kind: "org_proposal" });
    const { page, url, requests } = await openFixture(t, browser, appPort, 1280, { board, onAction: (_, res, body) => {
      assert.deepEqual(body, { action: "createOrg", team: "Fixture Org", brief: "Synthetic brief", members, provider: "local", managerId: "desk", onBehalfOf: "desk" });
      return json(res, { ok: true, board });
    } });
    await page.goto(url);
    const create = page.getByRole("button", { name: "Create 1 seats", exact: true });
    await shown(create);
    assert.equal(requests.length, 0);
    await create.click();
    await shown(page.getByText("Fixture Org founded with 1 seats", { exact: true }));
    assert.equal(requests.length, 1);
  });

  for (const width of [320, 390, 1280]) {
    await t.test(`required sign-in gate is truthful at ${width}px`, async t => {
      const { page, url, requests } = await openFixture(t, browser, appPort, width, { signIn: true });
      await page.goto(url);
      await shown(page.getByRole("heading", { name: "Sign in to Botcrew" }));
      assert.equal(await page.getByRole("link", { name: "Sign in with Synthetic IdP" }).getAttribute("href"), "/api/auth/start?provider=stub");
      assert.deepEqual(requests, []);
      await noOverflow(page);
    });
    await t.test(`empty board opens a keyboard dialog and lands on the first agent at ${width}px`, async t => {
      const board = boardFixture({ empty: true });
      const { page, url, requests } = await openFixture(t, browser, appPort, width, {
        board, onAction: (_, res, body) => {
          assert.equal(body.action, "createAgent");
          assert.equal(body.name, "Synthetic Nova");
          assert.equal(body.role, "Fixture analyst");
          board.agents.push(seat("nova", body.name));
          return json(res, { ok: true, agentId: "nova", board });
        },
      });
      await page.goto(url);
      const opener = page.getByRole("button", { name: "Create your first agent", exact: true });
      await opener.focus();
      await opener.press("Enter");
      const dialog = page.getByRole("dialog", { name: "New agent" });
      await shown(dialog);
      const name = dialog.getByRole("textbox", { name: "Name", exact: true });
      await focused(page, name);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await focused(page, opener);
      await opener.press("Enter");
      await name.fill("Synthetic Nova");
      await dialog.getByRole("textbox", { name: "What do they do?" }).fill("Fixture analyst");
      await dialog.getByRole("button", { name: "Create agent", exact: true }).press("Enter");
      const composer = page.getByRole("textbox", { name: "Message Synthetic Nova" });
      await shown(composer);
      await focused(page, page.locator("main.sheet"));
      assert.equal(requests.length, 1);
      await noOverflow(page);
    });
  }

  await t.test("seat chronology renders one heading per visible day, ignoring memory proposal rows", async t => {
    const board = boardFixture();
    const row = (id, content, createdAt, kind = "message") => ({
      ...message(id, content, { agentId: "desk", teamId: null }), createdAt, kind,
    });
    board.messages.push(
      row("day1-a", "Morning note.", "2026-01-01T09:00:00Z"),
      row("day1-proposal", "Hidden proposal.", "2026-01-01T10:00:00Z", "memory_proposal"),
      row("day1-b", "Afternoon note.", "2026-01-01T12:00:00Z"),
      row("day2-proposal", "Hidden only day.", "2026-01-02T10:00:00Z", "memory_proposal"),
      row("day3-a", "First recent reply.", "2026-01-03T10:00:00Z"),
      row("day3-b", "Second recent reply.", "2026-01-03T11:00:00Z"),
    );
    const { page, url, requests } = await openFixture(t, browser, appPort, 390, { board });
    await page.goto(url);
    await activateSeat(page, "Desk");
    await shown(page.getByText("Second recent reply.", { exact: true }));
    assert.deepEqual(await page.locator(".thread .rule-day > span").allTextContents(),
      ["Thursday, Jan 1", "Saturday, Jan 3"]);
    assert.deepEqual(await page.locator(".thread .entry-text").allTextContents(),
      ["Morning note.", "Afternoon note.", "First recent reply.", "Second recent reply."]);
    assert.deepEqual(requests, []);
  });

  await t.test("chat drafts reflow across seats and narrow screens without sending", async t => {
    const board = boardFixture({ twoSeats: true });
    board.messages.push(message("reply-layout", "An earlier reply.", { agentId: "desk", teamId: null }));
    const attachment = { id: "tiny-file", name: "fixture.txt", mime: "text/plain", size: 7 };
    const { page, url, requests } = await openFixture(t, browser, appPort, 320, { board, attachment, touch: true });
    await page.goto(url);
    const field = await activateSeat(page, "Desk");
    const form = page.getByRole("form", { name: "Message composer" });
    const note = form.locator("#dictation-unavailable");
    await shown(note);
    assert.equal(await note.evaluate(el => getComputedStyle(el).flexBasis), "auto",
      "the policy notice must fit its text instead of reserving a file-row's 180px basis");
    const fieldBox = await field.boundingBox();
    const box = await form.locator(".composer-box").boundingBox();
    assert.ok(fieldBox.width >= box.width * .85, "give the mobile draft its own writing line");
    await shown(form.getByRole("button", { name: "Attach files", exact: true }));
    const tools = page.locator(".entry-tools").filter({ has: page.getByRole("button", { name: "Copy", exact: true }) }).first();
    await shown(tools);
    assert.equal(await tools.evaluate(el => getComputedStyle(el).opacity), "1", "touch never needs hover to find message actions");

    await page.locator("#composer-files-input").setInputFiles({ name: "fixture.txt", mimeType: "text/plain", buffer: Buffer.from("fixture") });
    const queue = form.getByRole("group", { name: "Queued attachments" });
    await shown(queue.getByText("Add a message to send these files."));
    assert.match(await queue.textContent(), /7 B/);
    assert.ok(await form.getByRole("button", { name: "Send message" }).isDisabled());
    assert.match(await field.getAttribute("aria-describedby"), /attachment-caption-hint/);
    await queue.getByRole("button", { name: "Remove fixture.txt from draft" }).press("Enter");
    await focused(page, field);
    const baseline = (await field.boundingBox()).height;
    await field.fill("A saved multiline draft.\nAnother line.\nOne more line.\nLast line.");
    const tall = (await field.boundingBox()).height;
    assert.ok(tall > baseline * 2, "a multiline draft expands as it is entered");
    const second = await activateSeat(page, "Studio");
    assert.equal(await second.inputValue(), "");
    assert.ok((await second.boundingBox()).height <= baseline + 2, "an empty seat does not inherit the previous draft height");
    const restored = await activateSeat(page, "Desk");
    assert.match(await restored.inputValue(), /Last line/);
    assert.ok((await restored.boundingBox()).height >= tall - 2, "restored draft expands without another keystroke");
    const wrapping = "Short words fit on one desktop line but wrap to several lines when the narrow writing surface returns.";
    await restored.fill(wrapping);
    const narrow = (await restored.boundingBox()).height;
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.waitForFunction(({ narrow }) => document.querySelector(".composer textarea")?.getBoundingClientRect().height < narrow - 5, { narrow });
    await page.setViewportSize({ width: 320, height: 850 });
    await page.waitForFunction(({ narrow }) => document.querySelector(".composer textarea")?.getBoundingClientRect().height >= narrow - 2, { narrow });
    await noOverflow(page);
    assert.equal(await restored.inputValue(), wrapping);
    assert.deepEqual(requests, [], "editing, sizing, and switching drafts never sends a turn");
  });

  await t.test("short 320×480 Workbench keeps the dock and a multiline composer operable", async t => {
    const board = boardFixture({ twoSeats: true });
    const attachment = { id: "short-screen-file", name: "fixture.txt", mime: "text/plain", size: 7 };
    const { page, url, requests } = await openFixture(t, browser, appPort, 320, { board, attachment, touch: true, height: 480 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(url);
    const field = await activateSeat(page, "Desk");
    const form = page.getByRole("form", { name: "Message composer" });
    const attach = form.getByRole("button", { name: "Attach files", exact: true });
    const send = form.getByRole("button", { name: "Send message", exact: true });
    const nav = page.getByRole("navigation", { name: "Sections" });
    const toggle = nav.getByRole("button", { name: "Toggle section panel", exact: true });
    const dockControls = nav.locator(".rail-items button, .rail-foot button");
    const draft = "Fixture draft for Desk only.\nSecond line.\nThird line.\nKeep this unsent.";
    const hit = async (locator, label) => {
      const result = await locator.evaluate(el => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return {
          fits: width > 0 && height > 0 && x >= -1 && y >= -1 &&
            x + width <= innerWidth + 1 && y + height <= innerHeight + 1,
          hits: el.contains(document.elementFromPoint(x + width / 2, y + height / 2)),
        };
      });
      assert.ok(result.fits && result.hits, `${label} fits the short viewport and receives pointer input`);
    };

    await page.locator("#composer-files-input").setInputFiles({ name: attachment.name, mimeType: attachment.mime, buffer: Buffer.from("fixture") });
    const queue = form.getByRole("group", { name: "Queued attachments" });
    await shown(queue.getByText(attachment.name, { exact: false }));
    await field.fill(draft);
    await hit(field, "Multiline writing field");
    await hit(attach, "Attach");
    await hit(send, "Send");
    await field.focus();
    await page.keyboard.press("Tab");
    await focused(page, attach);
    await send.focus();
    await focused(page, send);
    assert.ok(await send.isEnabled());

    await hit(toggle, "Panel toggle");
    assert.equal(await dockControls.count(), 10);
    for (const button of await dockControls.all()) await hit(button, `Closed drawer: ${await button.getAttribute("aria-label")}`);
    await toggle.press("Enter");
    await shown(page.locator("#section-panel.open"));
    assert.equal(await dockControls.count(), 10);
    for (const button of await dockControls.all()) await hit(button, await button.getAttribute("aria-label"));
    await page.keyboard.press("Escape");
    await focused(page, toggle);
    assert.equal(await field.inputValue(), draft, "opening and closing the drawer preserves the draft");
    await hit(send, "Send after closing the drawer");
    for (const button of await dockControls.all()) await hit(button, `After Escape: ${await button.getAttribute("aria-label")}`);
    await noOverflow(page);

    assert.equal(await (await activateSeat(page, "Studio")).inputValue(), "", "the other conversation does not inherit the draft");
    assert.equal(await form.getByRole("group", { name: "Queued attachments" }).count(), 0);
    assert.equal(await (await activateSeat(page, "Desk")).inputValue(), draft);
    await shown(queue.getByText(attachment.name, { exact: false }));
    const thread = page.locator("#workspace-main .sheet-body");
    assert.ok((await thread.boundingBox()).height > 0, "the thread keeps its own scrollport");
    const note = form.locator(".composer-note");
    await note.scrollIntoViewIfNeeded();
    await hit(note, "Composer details remain reachable by scrolling");
    for (const button of await dockControls.all()) await hit(button, `Scrolled composer: ${await button.getAttribute("aria-label")}`);
    await noOverflow(page);
    assert.deepEqual(requests, [], "navigation and composing did not send a turn or mutate the board");
  });

  await t.test("direct Send/Stop retains a partial, isolates drafts and never sends a removed attachment", async t => {
    const board = boardFixture({ twoSeats: true });
    const attachment = { id: "file-1", name: "fixture.txt", mime: "text/plain", size: 7 };
    const { page, url, requests } = await openFixture(t, browser, appPort, 390, { board, attachment, onAction: (_, res, body) => {
      assert.equal(body.action, "sendMessage");
      assert.equal(body.agentId, "desk");
      assert.equal(body.attachments, undefined);
      assert.equal(body.content, "Question for Desk");
      assert.equal(body.stream, true);
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
      sendFrame(res, { type: "delta", text: "Partial browser fixture." });
      res.on("close", () => board.messages.push(message("p1", "Partial browser fixture.", { agentId: "desk", teamId: null }, { incomplete: true, stopped: true })));
    } });
    await page.goto(url);
    let composer = await activateSeat(page, "Desk");
    await composer.fill("Question for Desk");
    await page.locator("#composer-files-input").setInputFiles({ name: "fixture.txt", mimeType: "text/plain", buffer: Buffer.from("fixture") });
    const remove = page.getByRole("button", { name: "Remove fixture.txt from draft" });
    await remove.press("Enter");
    await focused(page, composer);
    await remove.waitFor({ state: "hidden" });
    const second = await activateSeat(page, "Studio");
    assert.equal(await second.inputValue(), "");
    await second.fill("Second independent draft.");
    composer = await activateSeat(page, "Desk");
    assert.equal(await composer.inputValue(), "Question for Desk");
    const sendButton = page.getByRole("button", { name: "Send message", exact: true });
    await sendButton.press("Enter");
    const stop = page.locator(".composer").getByRole("button", { name: "Stop this reply", exact: true });
    await shown(stop);
    await focused(page, stop);
    await shown(page.getByText("Partial browser fixture.", { exact: true }));
    await stop.press("Enter");
    await stop.waitFor({ state: "detached" });
    await focused(page, composer);
    await shown(page.getByText(/saved and marked partial/));
    await shown(page.getByText("Partial browser fixture.", { exact: true }));
    assert.equal(requests.length, 1);
    await noOverflow(page);
  });

  await t.test("live tool labels distinguish reported outcomes without implying reply completion", async t => {
    const channel = Promise.withResolvers();
    const board = boardFixture();
    board.agents[0].capabilities.toolLoop = true;
    const { page, url, requests } = await openFixture(t, browser, appPort, 390, { board, onAction: (_, res, body) => {
      assert.equal(body.action, "sendMessage");
      assert.equal(body.agentId, "desk");
      assert.equal(body.content, "Synthetic tool status question");
      assert.equal(body.stream, true);
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
      sendFrame(res, { type: "tool", name: "Fixture tool", status: "running" });
      channel.resolve(res);
    } });
    await page.goto(url);
    const composer = await activateSeat(page, "Desk");
    await composer.fill("Synthetic tool status question");
    await page.getByRole("button", { name: "Send message", exact: true }).press("Enter");
    const res = await channel.promise;
    t.after(() => res.end());
    const live = page.locator(".entry-live");
    const stop = page.locator(".composer").getByRole("button", { name: "Stop this reply", exact: true });
    async function expectState(heading, card, waiting) {
      await shown(live.locator(".entry-head").getByText(heading, { exact: true }));
      await shown(live.locator(".consult-head").getByText(`Fixture tool · ${card}`, { exact: true }));
      await shown(live.getByText(waiting, { exact: true }));
      await shown(stop);
    }
    await expectState("tool running", "running", "Tool in progress…");
    sendFrame(res, { type: "tool", name: "Fixture tool", status: "completed" });
    await expectState("tool reported success", "reported success", "Tool reported success. Waiting for the model…");
    sendFrame(res, { type: "tool", name: "Fixture tool", status: "failed" });
    await expectState("tool reported failure", "failed or refused", "Tool failed or was refused. Waiting for the model…");
    sendFrame(res, { type: "tool", name: "Fixture tool", status: ["completed"] });
    await expectState("tool status unknown", "status unavailable", "Tool status is unavailable. Waiting for the model…");
    sendFrame(res, { type: "tool", name: "Fixture tool", status: "running" });
    await expectState("tool running", "running", "Tool in progress…");
    sendFrame(res, { type: "tool", name: "Fixture tool" });
    await expectState("tool status unknown", "status unavailable", "Tool status is unavailable. Waiting for the model…");
    sendFrame(res, { type: "delta", text: "Synthetic answer text." });
    await shown(live.getByText("Synthetic answer text.", { exact: true }));
    assert.equal(await live.getByText("Tool status is unavailable. Waiting for the model…", { exact: true }).count(), 0);
    await stop.press("Enter"); await stop.waitFor({ state: "detached" });
    assert.equal(requests.length, 1);
    await noOverflow(page);
  });

  await t.test("routine starters fill local editable drafts and only confirmed Save creates a routine", async t => {
    const board = boardFixture({ twoSeats: true });
    const { page, url, requests } = await openFixture(t, browser, appPort, 390, { board, onAction: (_, res, body) => {
      assert.equal(body.action, "createRoutine");
      return json(res, { ok: true, board });
    } });
    await page.goto(url);
    await activateSeat(page, "Desk");
    const open = page.getByRole("button", { name: "Routine", exact: true });
    await open.click();
    const dialog = page.getByRole("dialog", { name: "New routine" });
    await shown(dialog);
    const name = dialog.getByRole("textbox", { name: "Name", exact: true });
    const prompt = dialog.getByRole("textbox", { name: "What should they do?" });
    const agent = dialog.getByRole("combobox", { name: "Agent", exact: true });
    await agent.selectOption("studio");
    await dialog.getByText("Start from a template", { exact: true }).press("Enter");
    const template = dialog.getByRole("combobox", { name: "Template", exact: true });
    const time = dialog.getByLabel("Time of day");
    // Editing only the cadence is still authored work, even with both text fields empty.
    await time.fill("10:00");
    await dialog.getByRole("button", { name: "Use template", exact: true }).press("Enter");
    assert.equal(await time.inputValue(), "10:00");
    assert.equal(await name.inputValue(), "");
    await dialog.getByRole("button", { name: "Keep existing draft", exact: true }).click();
    assert.equal(await time.inputValue(), "10:00");
    await dialog.getByRole("button", { name: "Use template", exact: true }).click();
    await dialog.getByRole("button", { name: "Replace draft fields", exact: true }).press("Enter");
    assert.equal(await name.inputValue(), "Daily priorities");
    assert.match(await prompt.inputValue(), /evidence is missing/);
    assert.equal(await agent.inputValue(), "studio");
    await prompt.fill("Keep this draft.");
    await template.selectOption("handoff");
    await dialog.getByRole("button", { name: "Use template", exact: true }).click();
    await dialog.getByRole("button", { name: "Keep existing draft", exact: true }).click();
    assert.equal(await prompt.inputValue(), "Keep this draft.");
    await dialog.getByRole("button", { name: "Use template", exact: true }).click();
    await agent.selectOption("desk");
    assert.equal(await dialog.getByRole("button", { name: "Replace draft fields" }).count(), 0);
    await dialog.getByRole("button", { name: "Use template", exact: true }).click();
    assert.equal(await prompt.inputValue(), "Keep this draft.");
    await dialog.getByRole("button", { name: "Replace draft fields", exact: true }).press("Enter");
    assert.equal(await name.inputValue(), "Weekly handoff");
    assert.match(await prompt.inputValue(), /whole week/);
    assert.equal(await agent.inputValue(), "desk");
    await time.fill("15:00");
    await name.fill("Friday team handoff");
    await prompt.fill("Reviewed custom instructions.");
    assert.equal(requests.length, 0);
    await noOverflow(page);
    await dialog.getByRole("button", { name: "Save routine", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0].body, { action: "createRoutine", name: "Friday team handoff", description: "Reviewed custom instructions.", agentId: "desk", schedule: "Every Friday at 3:00 PM" });
  });

  await t.test("routine templates cannot be opened by a read-only viewer", async t => {
    const board = boardFixture();
    board.identity.signedIn.role = "viewer";
    const { page, url, requests } = await openFixture(t, browser, appPort, 1280, { board });
    await page.goto(url);
    // Read-only conversation intentionally has no composer textbox; open the seat directly.
    await page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Agents", exact: true }).click();
    await page.locator("#section-panel").getByRole("button", { name: /Desk/ }).first().click();
    await shown(page.getByRole("button", { name: "Routine", exact: true }));
    assert.equal(await page.getByRole("button", { name: "Routine", exact: true }).isDisabled(), true);
    assert.equal(await page.getByText("Start from a template", { exact: true }).count(), 0);
    assert.equal(requests.length, 0);
  });

  await t.test("routine failure preserves form, successful retry sends the same schedule", async t => {
    const board = boardFixture();
    let attempts = 0;
    const { page, url, requests } = await openFixture(t, browser, appPort, 1280, { board, onAction: (_, res, body) => {
      assert.equal(body.action, "createRoutine");
      if (++attempts === 1) return json(res, { error: "Fixture failure" }, 400);
      return json(res, { ok: true, board });
    } });
    await page.goto(url);
    await activateSeat(page, "Desk");
    const open = page.getByRole("button", { name: "Routine", exact: true });
    await open.press("Enter");
    const dialog = page.getByRole("dialog", { name: "New routine" });
    const name = dialog.getByRole("textbox", { name: "Name", exact: true });
    const details = dialog.getByRole("textbox", { name: "What should they do?" });
    await shown(dialog);
    await focused(page, name);
    await name.fill("Fixture schedule");
    await details.fill("Read the test board.");
    const save = dialog.getByRole("button", { name: "Save routine" });
    await save.press("Enter");
    await shown(dialog.getByRole("alert"));
    assert.equal(await name.inputValue(), "Fixture schedule");
    assert.equal(await details.inputValue(), "Read the test board.");
    await save.press("Enter");
    await dialog.waitFor({ state: "hidden" });
    await focused(page, open);
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[0], requests[1]);
    assert.equal(requests[1].body.schedule, "Every day at 8:00 AM");
  });

  await t.test("an earlier routine response cannot dismiss or overwrite a newly opened form", async t => {
    const board = boardFixture();
    const pending = Promise.withResolvers(), respond = Promise.withResolvers();
    t.after(() => respond.resolve());
    const { page, url, requests } = await openFixture(t, browser, appPort, 1280, { board, onAction: async (_, res, body) => {
      assert.equal(body.action, "createRoutine");
      assert.equal(body.name, "Original delayed fixture");
      pending.resolve();
      await respond.promise;
      return json(res, { ok: true, board });
    } });
    await page.goto(url);
    await activateSeat(page, "Desk");
    const open = page.getByRole("button", { name: "Routine", exact: true });
    const dialog = page.getByRole("dialog", { name: "New routine" });
    const name = dialog.getByRole("textbox", { name: "Name", exact: true });
    const details = dialog.getByRole("textbox", { name: "What should they do?" });
    await open.press("Enter");
    await name.fill("Original delayed fixture");
    await details.fill("Fixture instructions.");
    await dialog.getByRole("button", { name: "Save routine" }).press("Enter");
    await Promise.race([pending.promise, delay(8000, undefined, { ref: false }).then(() => assert.fail("Synthetic routine request did not start"))]);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).press("Enter");
    await dialog.waitFor({ state: "hidden" });
    await open.press("Enter");
    await name.fill("Second unsubmitted draft");
    const returned = page.waitForResponse(response => response.url() === url + "api/board" && response.request().method() === "POST");
    respond.resolve();
    await returned;
    await dialog.locator("form:not([aria-busy])").waitFor({ state: "visible" });
    assert.equal(await name.inputValue(), "Second unsubmitted draft");
    assert.equal(requests.length, 1);
  });

  await t.test("team channel headings distinguish historical years without dropping recorded posts", async t => {
    const board = boardFixture();
    board.identity.signedIn.role = "viewer";
    const teamId = "fixtures";
    board.teams = [{ id: teamId, name: "Fixture Team", brief: "Synthetic", leadAgentId: "desk", creatorAgentId: null, createdAt: syntheticDate }];
    board.agents[0].teamId = teamId;
    const row = (id, content, createdAt, kind = "channel_post", scope = teamId) => ({
      ...message(id, content, { agentId: "desk", teamId: scope }), createdAt, kind,
    });
    board.messages.push(
      row("year1", "Older team note.", "2026-01-02T09:00:00Z"),
      row("year1-memory", "Recorded team memory.", "2026-01-02T11:00:00Z", "channel_memory"),
      row("seat-only", "Seat-only note.", "2026-01-02T12:00:00Z", "message", null),
      row("year2", "Later team note.", "2032-01-02T09:00:00Z"),
      row("year2-repeat", "Second later note.", "2032-01-02T23:59:00Z"),
      row("newday", "After midnight.", "2032-01-03T00:01:00Z"),
    );
    const { page, url, requests } = await openFixture(t, browser, appPort, 1280, { board });
    await page.goto(url);
    // Existing history may open directly on the touched seat. Clicking the active
    // Agents rail item then collapses its panel rather than navigating.
    const rail = page.getByRole("navigation", { name: "Sections" });
    const agents = rail.getByRole("button", { name: "Agents", exact: true });
    await shown(agents);
    if (await agents.getAttribute("aria-current") !== "page") await agents.click();
    await shown(agents.and(page.locator('[aria-current="page"]')));
    const panel = rail.getByRole("button", { name: "Toggle section panel", exact: true });
    if (await panel.getAttribute("aria-expanded") !== "true") await panel.click();
    const channel = page.locator("#section-panel").getByRole("button", { name: "Open the Fixture Team channel", exact: true });
    await shown(channel);
    await channel.click();
    await shown(page.getByText("After midnight.", { exact: true }));
    const year = await page.evaluate(() => new Date().getFullYear());
    const display = (label, dateYear) => year === dateYear ? label : `${label}, ${dateYear}`;
    assert.deepEqual(await page.locator(".thread.channel .rule-day > span").allTextContents(),
      [display("Friday, Jan 2", 2026), display("Friday, Jan 2", 2032), display("Saturday, Jan 3", 2032)]);
    assert.deepEqual(await page.locator(".thread.channel .entry-text").allTextContents(),
      ["Older team note.", "Recorded team memory.", "Later team note.", "Second later note.", "After midnight."]);
    assert.deepEqual(requests, []);
  });

  await t.test("viewer reviews and downloads only selected team structure without making requests to change it", async t => {
    const board = boardFixture();
    board.identity.signedIn.role = "viewer";
    const teamId = "private-team-id", otherId = "other-team-id";
    board.teams = [
      { id: teamId, name: "Template Fixture Team", brief: "private-team-brief", leadAgentId: "private-child-id", creatorAgentId: null, createdAt: syntheticDate },
      { id: otherId, name: "Other Fixture Team", brief: "", leadAgentId: null, creatorAgentId: null, createdAt: syntheticDate },
    ];
    board.agents = [
      { ...seat("private-child-id", "Analyst"), teamId, role: "Researcher", managerId: "private-parent-id", instructions: "private-seat-instructions", provider: "private-model" },
      { ...seat("private-parent-id", "Lead"), teamId, role: "Reviewer" },
      { ...seat("private-other-id", "Other private seat"), teamId: otherId },
    ];
    const { page, url, requests } = await openFixture(t, browser, appPort, 1280, { board });
    let downloadCount = 0;
    page.on("download", () => { downloadCount++; });
    await page.goto(url);
    const rail = page.getByRole("navigation", { name: "Sections" });
    await rail.getByRole("button", { name: "Organisation", exact: true }).click();
    const template = page.getByRole("region", { name: "Team structure template" });
    const review = template.getByRole("button", { name: "Review structural template", exact: true });
    const preview = template.getByRole("textbox", { name: "Exact JSON to download" });
    const download = template.getByRole("button", { name: "Download reviewed template (.json)", exact: true });
    await shown(review);
    assert.equal(await download.count(), 0);
    await review.press("Enter");
    await shown(preview);
    const json = await preview.inputValue();
    assert.equal(downloadCount, 0, "reviewing never downloads a file automatically");
    assert.deepEqual(JSON.parse(json), { format: "botcrew-team-structure", version: 1, team: { name: "Template Fixture Team", leadSeatKey: "seat-1", seats: [
      { key: "seat-1", name: "Analyst", role: "Researcher", reportsTo: "seat-2" },
      { key: "seat-2", name: "Lead", role: "Reviewer", reportsTo: null },
    ] } });
    assert.doesNotMatch(json, /private-|other-team-id|Other private seat/);
    const received = page.waitForEvent("download");
    await download.press("Enter");
    const file = await received;
    assert.equal(file.suggestedFilename(), "botcrew-team-structure.json");
    const stream = await file.createReadStream(), chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    assert.equal(Buffer.concat(chunks).toString("utf8"), json, "download is the exact reviewed document");
    assert.equal(downloadCount, 1);

    // A read-only activity refresh installs a changed board, invalidating the
    // review even if the previous structure subsequently returns.
    await rail.getByRole("button", { name: "Activity record", exact: true }).click();
    const refresh = page.getByRole("button", { name: "Refresh activity", exact: true });
    board.agents[0].role = "Updated synthetic role";
    await refresh.click();
    await shown(template.getByText("The displayed team structure changed. Review the current version before downloading.", { exact: true }));
    assert.equal(await preview.count(), 0);
    assert.equal(await download.count(), 0);
    const next = page.waitForResponse(response => response.url() === url + "api/board" && response.request().method() === "GET" && response.ok());
    board.agents[0].role = "Researcher";
    await refresh.click();
    await next;
    await shown(page.getByText("Researcher", { exact: true }).first());
    assert.equal(await preview.count(), 0);
    await rail.getByRole("button", { name: "Activity record", exact: true }).click();

    await review.click();
    await shown(preview);
    const panel = page.locator("#section-panel");
    await panel.getByRole("button", { name: /Other Fixture Team/ }).click();
    await shown(template.getByRole("button", { name: "Review structural template", exact: true }));
    assert.equal(await preview.count(), 0, "switching teams retires the previous review");
    await panel.getByRole("button", { name: /Template Fixture Team/ }).click();
    await shown(review);
    assert.equal(await preview.count(), 0);
    assert.equal(downloadCount, 1);
    assert.deepEqual(requests, []);
  });

  await t.test("team brief Stop keeps its partial post in the team channel", async t => {
    const board = boardFixture();
    board.teams = [{ id: "fixtures", name: "Fixture Team", brief: "Synthetic", leadAgentId: "desk", creatorAgentId: null, createdAt: syntheticDate }];
    board.agents[0].teamId = "fixtures";
    board.agents[0].provider = "fixture";
    board.profiles = [{ name: "fixture", label: "Synthetic model", model: "fixture", configured: true, builtIn: false, maxContextTokens: 8192, modelPinned: true }];
    board.modelConfigured = true;
    board.providers = { fixture: true };
    const { page, url, requests } = await openFixture(t, browser, appPort, 1280, { board, onAction: (_, res, body) => {
      assert.equal(body.action, "briefOrg");
      assert.equal(body.teamId, "fixtures");
      assert.equal(body.content, "Synthetic brief for the team.");
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
      sendFrame(res, { type: "start", runId: "brief-run", teamId: "fixtures", provider: "fixture", label: "Synthetic model", model: "fixture" });
      sendFrame(res, { type: "delta", text: "Partial team evidence." });
      res.on("close", () => board.messages.push(message("team-evidence", "Partial team evidence.", { agentId: "desk", teamId: "fixtures" }, { incomplete: true, stopped: true })));
    } });
    await page.goto(url);
    await page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Agents", exact: true }).click();
    await page.getByRole("button", { name: "Open the Fixture Team channel" }).click();
    const composer = page.getByRole("textbox", { name: "Brief Desk", exact: true });
    await composer.fill("Synthetic brief for the team.");
    await page.getByRole("button", { name: "Brief the organisation", exact: true }).press("Enter");
    const stop = page.locator(".composer").getByRole("button", { name: "Stop the brief", exact: true });
    await shown(stop);
    await focused(page, stop);
    await shown(page.getByText("Partial team evidence.", { exact: true }));
    await stop.press("Enter");
    await stop.waitFor({ state: "detached" });
    await focused(page, composer);
    await shown(page.getByText("Partial team evidence.", { exact: true }));
    assert.deepEqual(requests.map(entry => entry.body.action), ["briefOrg"]);
  });

  for (const width of [320, 1280]) {
    await t.test(`model setup distinguishes configuration from a live check at ${width}px`, async t => {
      const board = boardFixture();
      board.identity.signedIn.role = "viewer";
      board.profiles = [
        { name: "openai", label: "OpenAI", model: "fixture-default", configured: width === 1280, builtIn: true, maxContextTokens: 100 },
        { name: "team-endpoint", label: "Team Endpoint", model: "", configured: false, builtIn: false, maxContextTokens: 100 },
      ];
      board.modelConfigured = width === 1280;
      const { page, url, requests } = await openFixture(t, browser, appPort, width, { board });
      await page.goto(url);
      await shown(page.locator(".workbench"));
      const menu = page.getByRole("button", { name: "Open the section menu" });
      if (await menu.isVisible()) await menu.click();
      await page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Settings", exact: true }).click();
      const models = page.getByRole("button", { name: /Models & usage/ });
      if (!(await models.isVisible()) && await menu.isVisible()) await menu.click();
      await models.click();

      const list = page.getByRole("list", { name: "Server model configuration" });
      await shown(list);
      await shown(list.getByRole("listitem").filter({ hasText: "Team Endpoint" }).getByText("Not configured"));
      await shown(list.getByText("Model not set"));
      if (board.modelConfigured) {
        await shown(list.getByRole("listitem").filter({ hasText: "OpenAI" }).getByText("Configured", { exact: true }));
        await shown(page.getByText(/does not confirm a working connection/));
      } else {
        await shown(page.getByText(/No model provider is configured/));
      }
      const provider = page.getByRole("combobox", { name: "Provider", exact: true });
      const installation = page.getByRole("combobox", { name: "Installation" });
      const disclosure = page.locator("summary").filter({ hasText: "How to connect a model provider" });
      assert.equal(await provider.count(), 0, "guide is collapsed initially");
      await disclosure.press("Enter");
      await page.keyboard.press("Tab");
      await focused(page, provider);
      await shown(page.getByText("OPENAI_API_KEY", { exact: true }));
      await shown(page.getByText(".env", { exact: true }));
      await provider.selectOption("profile:team-endpoint");
      for (const text of ["PROVIDERS", "TEAM_ENDPOINT_BASE_URL", "TEAM_ENDPOINT_MODEL", "TEAM_ENDPOINT_API_KEY"]) {
        await shown(page.getByText(text, { exact: true }));
      }
      await page.keyboard.press("Tab");
      await focused(page, installation);
      await installation.selectOption("node");
      await shown(page.getByText(".env.local", { exact: true }));
      await provider.selectOption("example");
      await shown(page.getByText("MY_ENDPOINT_API_KEY", { exact: true }));
      await provider.selectOption("xai");
      await shown(page.getByText("XAI_API_KEY", { exact: true }));
      await shown(page.getByText(/may charge for that call/));
      await noOverflow(page);
      assert.equal(await disclosure.locator("..").getByRole("textbox").count(), 0);
      await disclosure.press("Space");
      assert.equal(await installation.count(), 0);
      assert.deepEqual(requests, [], "reading setup instructions must not mutate a workspace or run a model");
    });
  }

  for (const [width, role] of [[320, "owner"], [1280, "owner"], [390, "viewer"]]) {
    await t.test(`workspace file selection stays local until explicit confirmation at ${width}px (${role})`, async t => {
      const board = boardFixture();
      board.identity.signedIn.role = role;
      const { page, url, requests } = await openFixture(t, browser, appPort, width, { board });
      const { assertWorkspaceTransfer } = await import("./workspace-transfer.mjs");
      await assertWorkspaceTransfer(page, url, board, role === "owner");
      await noOverflow(page);
      assert.deepEqual(requests, [], "reviewing a file must not send any board mutations");
    });
  }

  await t.test("seat settings show normalized budget and paused peers without rewriting allowances", async t => {
    for (const role of ["owner","operator","viewer"]) {
      const board = boardFixture({twoSeats:true});
      board.identity.signedIn.role = role;
      const [desk, studio] = board.agents;
      desk.teamId = studio.teamId = "settings-fixture";
      studio.status = "PAUSED";
      board.teams = [{ id:"settings-fixture", name:"Settings fixture", brief:"Synthetic", leadAgentId:desk.id, creatorAgentId:null, createdAt:syntheticDate }];
      desk.capabilities = {...desk.capabilities, tools:["consult_teammate","handoff","calc","json_transform"],
        deniedTools:["json_transform"], canConsult:[studio.id], canHandoffTo:[], maxTurns:null, modelParams:{maxTokens:4000}};
      const original = structuredClone(desk.capabilities);
      const {page,url,requests} = await openFixture(t,browser,appPort,1280,{board,onAction:(_req,res,body)=>{
        assert.notEqual(role,"viewer","a viewer must not submit");
        assert.deepEqual(body,{action:"updateAgent",agentId:desk.id,name:desk.name,role:desk.role,instructions:desk.instructions,
          provider:desk.provider,capabilities:{...original,modelParams:{maxTokens:65}}});
        return json(res,{ok:true,board});
      }});
      await page.goto(url);
      if (role === "viewer") {
        await page.getByRole("navigation",{name:"Sections"}).getByRole("button",{name:"Agents",exact:true}).click();
        await page.locator("#section-panel").getByRole("button",{name:/Desk/}).first().click();
      } else await activateSeat(page,"Desk");
      await page.getByRole("button",{name:"Agent",exact:true}).click();
      const dialog = page.getByRole("dialog",{name:"Desk settings",exact:true});
      await dialog.getByRole("button",{name:"Capabilities",exact:true}).click();
      const tokens = dialog.getByRole("spinbutton",{name:"Max tokens",exact:true});
      const turns = dialog.getByRole("spinbutton",{name:"Max turns",exact:true});
      const outputBudget = dialog.locator("#seat-output-preview");
      assert.deepEqual(await tokens.evaluate(el => [el.min,el.max,el.step,el.value,el.validity.valid]), ["64","4000","1","4000",true]);
      assert.equal(await turns.inputValue(),"");
      await shown(dialog.getByText(/No seat-specific turn limit set\. Editing sets one/));
      // has locators are evaluated relative to each row/column; do not include a dialog ancestor.
      const consult = dialog.locator(".tool-row").filter({has:page.getByText("Consult a teammate",{exact:true})});
      const denied = dialog.locator(".tool-row").filter({has:page.getByText("JSON transform",{exact:true})});
      await shown(consult.getByText("no active peer",{exact:true}));
      await shown(denied.getByText("excluded",{exact:true}));
      assert.ok(await consult.getByRole("checkbox").isChecked(),"the declaration is retained");
      const allowed = dialog.locator(".reach-col").filter({has:page.getByText("Consult",{exact:true})}).getByRole("checkbox",{name:/Studio.*Paused/});
      assert.ok(await allowed.isChecked(),"paused peer remains in the stored allowance");
      await shown(dialog.getByText(/not currently an eligible chat peer/));
      await shown(dialog.getByText("Resolved draft grants (not runtime access): calc · skills: none",{exact:true}));
      if (role === "viewer") {
        assert.ok(await tokens.isDisabled());
        assert.ok(await turns.isDisabled());
        assert.ok(await consult.getByRole("checkbox").isDisabled());
        assert.ok(await allowed.isDisabled());
        assert.ok(await dialog.getByRole("button",{name:"Save",exact:true}).isDisabled());
        await page.keyboard.press("Escape");
        await dialog.waitFor({state:"detached"});
        assert.deepEqual(requests,[],"viewers can see limits and declarations but cannot submit");
        continue;
      }
      await tokens.fill("8192");
      assert.equal(await tokens.inputValue(),"8192","draft entry is not silently rewritten");
      assert.ok(await tokens.evaluate(el=>el.validity.rangeOverflow));
      assert.match(await outputBudget.textContent(),/4000 tokens/);
      await tokens.fill("64");
      assert.ok(await tokens.evaluate(el=>el.validity.valid));
      assert.match(await outputBudget.textContent(),/64 tokens/);
      await tokens.fill("");
      assert.match(await outputBudget.textContent(),/400 tokens/);
      await tokens.fill("65");
      assert.ok(await tokens.evaluate(el=>el.validity.valid),"ordinary integral values need not be multiples of 64");
      assert.match(await outputBudget.textContent(),/65 tokens/);
      await dialog.getByRole("button",{name:"Identity",exact:true}).click();
      await dialog.getByRole("button",{name:"Capabilities",exact:true}).click();
      assert.equal(await tokens.inputValue(),"65");
      assert.ok(await allowed.isChecked());
      assert.deepEqual(requests,[],"editing and showing readiness is read-only before Save");
      const response = page.waitForResponse(r=>new URL(r.url()).pathname==="/api/board" && r.request().method()==="POST");
      await dialog.getByRole("button",{name:"Save",exact:true}).click();
      assert.ok((await response).ok());
      assert.equal(requests.length,1,"only the existing explicit Save action reaches the synthetic board");
    }
  });

  await t.test("settings distinguish explicit zero retention from inherited defaults", async t => {
    const board = boardFixture();
    const { page, url, requests } = await openFixture(t, browser, appPort, 1280, { board, onAction: (_, res, body) => {
      assert.deepEqual(body, { action: "updateRetention", eventsDays: 0, usageDays: null });
      board.workspace.retentionEventsDays = 0;
      return json(res, { ok: true, board });
    } });
    await page.goto(url);
    await page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Settings", exact: true }).click();
    const events = page.getByRole("spinbutton", { name: "Events retention days" });
    const usage = page.getByRole("spinbutton", { name: "Usage retention days" });
    assert.equal(await events.inputValue(), "");
    assert.equal(await usage.inputValue(), "");
    await events.fill("0");
    await page.getByRole("button", { name: "Save retention" }).press("Enter");
    await shown(page.getByText("Retention saved", { exact: true }));
    await page.reload();
    await page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Settings", exact: true }).click();
    assert.equal(await events.inputValue(), "0");
    assert.equal(await usage.inputValue(), "");
    assert.equal(requests.length, 1);
  });

  for (const width of [390, 1280]) {
    await t.test(`legacy settings, nested confirmation, Run and team dialog focus at ${width}px`, async t => {
      const board = boardFixture();
      const { page, url } = await openFixture(t, browser, appPort, width, { board });
      await assertLegacyDialogs(page, url, board);
      await noOverflow(page);
    });
  }

  for (const role of ["viewer", "operator", "member", "owner", null]) {
    await t.test(`Workbench permissions for ${role ?? "cookie demo"}`, async t => {
      const board = boardFixture({ empty: true });
      const { page, url } = await openFixture(t, browser, appPort, 1280, { board });
      await assertWorkbenchAccess(page, url, board, role);
      await noOverflow(page);
    });
  }

  for (const [index, approval] of approvalFocusCases.entries()) {
    await t.test(`approval keyboard focus and status transition (${index + 1})`, async t => {
      const board = boardFixture();
      const { page, url } = await openFixture(t, browser, appPort, 1280, { board });
      await assertApprovalFocus(page, url, board, approval);
      await noOverflow(page);
    });
  }
});
