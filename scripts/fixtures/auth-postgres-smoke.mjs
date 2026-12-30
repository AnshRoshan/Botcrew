// Independent-session PostgreSQL and actual authenticated HTTP QA. Synthetic identities only.
import assert from "node:assert/strict";
import { assertSkillHistory } from "./skill-history-smoke.mjs";
import { assertUsageHistory } from "./usage-history-smoke.mjs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { readFile, readdir, unlink } from "node:fs/promises";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { assertWorkspaceHistory } from "./workspace-history-native.mjs";
import { assertAnswerFiles, downloadAnswer, answerRecord } from "./answer-files-smoke.mjs";
import { assertNativeIngress, fixtureCipherKey } from "./native-ingress-smoke.mjs";
import { hashSessionToken, persistVerifiedSignIn } from "../../src/lib/auth-admission.ts";
import { loadEnrollmentPolicy } from "../../src/lib/auth-enrollment.ts";
import { governWorkspaceMembership } from "../../src/lib/auth-member-governance.ts";
import { lockMembershipMutations } from "../../src/lib/auth-membership-lock.ts";
import { createRestoredWorkspace } from "../../src/lib/auth-restore-lifecycle.ts";
import { buildRestorePlan } from "../../src/lib/restore-plan.ts";
import { persistRestorePlan } from "../../src/lib/restore-persist.ts";

const dbName = "arova_auth_acceptance";
const bootstrapEmail = "bootstrap@example.invalid";
const operatorEmail = "operator@example.invalid";
const viewerEmail = "viewer@example.invalid";
const policy = loadEnrollmentPolicy({
  REQUIRE_SIGNIN: "1", AUTH_BOOTSTRAP_OWNER_EMAIL: bootstrapEmail,
  AUTH_ALLOWED_SIGNIN_EMAILS: [operatorEmail, viewerEmail].join(","),
});
const admission = (database, subject, email) => persistVerifiedSignIn(database, {
  issuer: "https://idp.example.invalid", identity: { subject, email, name: subject, picture: "" }, sessionDays: 1,
}, { policy, verifiedEmail: email });
const sourceAgent = "e2100000-0000-4000-8000-000000000001";
const oldAgent = "e2100000-0000-4000-8000-000000000002";
const restoreFixture = {
  kind: "arova-export", version: 1, mode: "full", workspace: { name: "Synthetic dormant fixture", timezone: "UTC" },
  teams: [], agents: [{ id: oldAgent, name: "Suspended synthetic seat", role: "Fixture role", status: "ACTIVE" }],
  messages: [{ id: "e2100000-0000-4000-8000-000000000003", agentId: oldAgent, role: "assistant", content: "Only synthetic evidence.", kind: "approval_request", metadata: { approvalId: oldAgent } }],
  routines: [{ id: "e2100000-0000-4000-8000-000000000004", agentId: oldAgent, name: "Synthetic routine", description: "Never executes", schedule: "Every hour", timezone: "UTC", enabled: true }],
  runs: [], steps: [], memories: [], goals: [], watches: [], skills: [], skillVersions: [], jobs: [{ id: oldAgent }], sessions: [{ id: oldAgent }],
};
const workspaceHeader = "x-arova-workspace";
const assertGranted = (admitted) => { assert.equal(admitted.ok, true, admitted.error); return admitted; };

async function startApp(t, databaseUrl) {
  assert.ok(existsSync(".next/BUILD_ID"), "Use a built Next application.");
  for (const name of [".env", ".env.local", ".env.production", ".env.production.local"]) {
    assert.ok(!existsSync(name), `Use a disposable checkout without ${name}.`);
  }
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
  const base = `http://localhost:${port}`;
  const app = spawn(process.execPath, ["--import", new URL("./discord-transport-fixture.mjs", import.meta.url).href, "node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], {
    env: {
      PATH: process.env.PATH, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1",
      REQUIRE_SIGNIN: "1", SCHEDULER_WORKER: "off", DATABASE_URL: databaseUrl.href,
      CREDENTIAL_ENCRYPTION_KEY: fixtureCipherKey,
    }, stdio: ["ignore", "pipe", "pipe"],
  });
  const exit = once(app, "exit");
  t.after(async () => {
    if (app.exitCode !== null || app.signalCode !== null) return;
    app.kill("SIGTERM");
    const kill = setTimeout(() => app.kill("SIGKILL"), 3000).unref();
    try { await exit; } finally { clearTimeout(kill); }
  });
  let log = "";
  for (const pipe of [app.stdout, app.stderr]) pipe.on("data", chunk => { log = (log + chunk).slice(-2000); });
  for (let wait = 0; wait < 120; wait++) {
    if (app.exitCode !== null || app.signalCode !== null) assert.fail(log);
    try {
      if ((await fetch(base + "/api/ready", { signal: AbortSignal.timeout(1000) })).ok) return base;
    } catch { /* Bounded start-up check for the fixture only. */ }
    await delay(100);
  }
  assert.fail(`Could not start the synthetic auth fixture: ${log}`);
}

test("post-hardening identity, restore and tenant isolation against independent PostgreSQL sessions", { timeout: 90_000 }, async t => {
  const address = new URL(process.env.AROVA_AUTH_ACCEPTANCE_DATABASE_URL ?? "postgresql://invalid");
  assert.equal(address.protocol, "postgresql:");
  assert.ok(["127.0.0.1", "db"].includes(address.hostname));
  assert.equal(address.username, "arova");
  assert.equal(address.password, "arova_smoke_fixture");
  assert.equal(address.pathname, `/${dbName}`);
  assert.equal(address.search, "");
  assert.equal(address.hash, "");
  // overlap() later observes these exact backend PIDs; keep the four fixture sessions alive between scenarios.
  const poolOptions = { connectionString: address.href, max: 1, idleTimeoutMillis: 0, connectionTimeoutMillis: 5000, statement_timeout: 9000 };
  const a = new pg.Pool({ ...poolOptions, application_name: "arova-auth-fixture-a" });
  const b = new pg.Pool({ ...poolOptions, application_name: "arova-auth-fixture-b" });
  const observer = new pg.Pool({ ...poolOptions, application_name: "arova-auth-fixture-observer" });
  const hold = new pg.Pool({ ...poolOptions, application_name: "arova-auth-fixture-lock-holder" });
  t.after(() => Promise.all([a.end(), b.end(), observer.end(), hold.end()]));
  const qa = drizzle(a), qb = drizzle(b), blocker = drizzle(hold);
  const select = async (q, args) => (await observer.query(q, args)).rows;
  const pids = await Promise.all([a, b, observer, hold].map(async pool => (await pool.query("select pg_backend_pid() as pid")).rows[0].pid));
  assert.equal(new Set(pids).size, 4, "must use physically independent PostgreSQL sessions");
  assert.deepEqual(await select("select count(*)::int as tables from pg_tables where schemaname='public'"), [{ tables: 0 }], "refusing a nonempty database");
  const migrations = (await readdir("drizzle")).filter(file => /^\d{4}_.+\.sql$/.test(file)).sort();
  assert.ok(migrations.length > 1);
  const ddl = await Promise.all(migrations.map(file => readFile(`drizzle/${file}`, "utf8")));
  await observer.query(`BEGIN;\n${ddl.join("\n")}\nCOMMIT;`);

  // Hold the exact application lock, prove that both server sessions have reached it through
  // real DB lock state, then let them race. No inference from timing alone.
  async function overlap(left, right) {
    const acquired = Promise.withResolvers();
    const unblock = Promise.withResolvers();
    const locked = blocker.transaction(async tx => {
      await lockMembershipMutations(tx);
      acquired.resolve();
      await unblock.promise;
    });
    void locked.catch(error => acquired.reject(error));
    await acquired.promise;
    const pair = Promise.allSettled([left(), right()]);
    try {
      const cutoff = Date.now() + 3000;
      for (;;) {
        const { waits } = (await select("select count(*)::int as waits from pg_locks where locktype='advisory' and not granted and pid=any($1::int[])", [pids.slice(0, 2)]))[0];
        if (waits === 2) break;
        if (Date.now() >= cutoff) assert.fail("both application sessions must concurrently wait on the admission/governance lock");
        await delay(20);
      }
    } finally {
      unblock.resolve();
      await locked;
    }
    return (await pair).map(result => {
      if (result.status === "rejected") throw result.reason;
      return result.value;
    });
  }

  let owner;
  await t.test("overlapping first-owner enrollments create one owner, one session and one workspace", async () => {
    const outcomes = await overlap(() => admission(qa, "Fixture bootstrap A", bootstrapEmail), () => admission(qb, "Fixture bootstrap B", bootstrapEmail));
    const accepted = outcomes.filter(r => r.ok);
    assert.equal(accepted.length, 1);
    owner = accepted[0];
    assert.equal(owner.actor.role, "owner");
    assert.match(outcomes.find(r => !r.ok).error, /explicitly allowed/);
    assert.deepEqual(await select("select (select count(*)::int from workspaces) as workspaces, (select count(*)::int from users) as users, (select count(*)::int from sessions) as sessions"), [{ workspaces: 1, users: 1, sessions: 1 }]);
  });
  assert.ok(owner, "bootstrap must succeed before dependent fixture cases");

  await t.test("racing self-demotions cannot remove the last owner", async () => {
    const second = assertGranted(await admission(qb, "Fixture second owner", operatorEmail));
    const { workspaceId } = owner.actor;
    assertGranted(await governWorkspaceMembership(qa, workspaceId, owner.actor, owner.token, { kind: "role", userId: second.actor.userId, role: "owner" }));
    second.actor.role = "owner";
    const { userId: ownerId } = owner.actor;
    const outcomes = await overlap(
      () => governWorkspaceMembership(qa, workspaceId, owner.actor, owner.token, { kind: "role", userId: ownerId, role: "operator" }),
      () => governWorkspaceMembership(qb, workspaceId, second.actor, second.token, { kind: "role", userId: second.actor.userId, role: "operator" }),
    );
    assert.equal(outcomes.filter(outcome => outcome.ok).length, 1);
    assert.match(outcomes.find(outcome => !outcome.ok).error, /last owner/);
    const active = await select("select user_id from memberships where workspace_id=$1 and role='owner' and removed_at is null", [workspaceId]);
    assert.equal(active.length, 1);
    if (active[0].user_id === second.actor.userId) owner = second;
    else assert.equal(active[0].user_id, ownerId);
  });

  const base = await startApp(t, address);
  async function http(path, { method = "GET", token, workspace, body } = {}) {
    const response = await fetch(base + path, {
      method, signal: AbortSignal.timeout(9000), redirect: "manual",
      headers: {
        origin: base, ...(token ? { cookie: `arova_session=${token}` } : {}),
        ...(workspace ? { [workspaceHeader]: workspace } : {}),
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, data: await response.json(), cookie: response.headers.get("set-cookie") };
  }

  let viewer;
  await t.test("verified owner and viewer see only allowed workspace data; anonymous and viewer writes refuse", async () => {
    viewer = assertGranted(await admission(qb, "Fixture viewer", viewerEmail));
    const { workspaceId } = owner.actor;
    assertGranted(await governWorkspaceMembership(qa, workspaceId, owner.actor, owner.token, { kind: "role", userId: viewer.actor.userId, role: "viewer" }));
    await observer.query("insert into agents(id,workspace_id,name,role) values($1,$2,'Source fixture seat','Fixture')", [sourceAgent, workspaceId]);
    const anonymous = await http("/api/board");
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.data.code, "SIGN_IN_REQUIRED");
    const own = await http("/api/board", { token: owner.token });
    assert.equal(own.status, 200);
    assert.equal(own.data.identity.signedIn.role, "owner");
    assert.ok(own.data.identity.people.length >= 2);
    const read = await http("/api/board", { token: viewer.token });
    assert.equal(read.status, 200);
    assert.equal(read.data.identity.signedIn.role, "viewer");
    assert.deepEqual(read.data.identity.people, []);
    assert.ok(read.data.agents.some(agent => agent.id === sourceAgent));
    const refused = await http("/api/board", { method: "POST", token: viewer.token, workspace: workspaceId, body: { action: "renameWorkspace", name: "Not allowed" } });
    assert.equal(refused.status, 403);
    const deniedRestore = await http("/api/import", { method: "POST", token: viewer.token, workspace: workspaceId, body: restoreFixture });
    assert.equal(deniedRestore.status, 403);
    const cross = await http(`/api/export?mode=full&workspace=ac000000-0000-4000-8000-000000000099`, { token: viewer.token });
    assert.equal(cross.status, 409);
    assert.equal(cross.data.code, "WORKSPACE_CHANGED");
  });

  await t.test("workspace message discovery uses active subjects, current membership and visible text only", async () => {
    await assertWorkspaceHistory({ base, pool: observer, workspace: owner.actor.workspaceId, ownerToken: owner.token, viewerToken: viewer.token });
  });

  await t.test("local SKILL.md is inert until its exact workspace revision is reviewed", async () => {
    const workspace = owner.actor.workspaceId;
    const act = (body, token = owner.token) => http("/api/board", { method: "POST", token, workspace, body });
    const markdown = "---\nname: release-review\nstatus: active\nscope: seat\nallowed-tools: web_fetch, calc\nversion: 41\n---\nReview the synthetic release note.";
    assert.equal((await act({ action: "importSkill", markdown }, viewer.token)).status, 403);
    const imported = await act({ action: "importSkill", markdown, status: "active", toolGrants: ["calc"] });
    assert.equal(imported.status, 200, imported.data.error);
    const skillId = imported.data.skillId;
    const row = imported.data.board.skills.find(s => s.id === skillId);
    assert.deepEqual([row.status, row.currentVersion, row.scope, row.toolGrants], ["draft", 1, "org", []]);
    assert.deepEqual(await select("select version, tool_grants, notes from skill_versions where skill_id=$1", [skillId]),
      [{ version: 1, tool_grants: [], notes: "Local Markdown import; grants not imported" }]);
    assert.equal((await act({ action: "importSkill", markdown })).status, 400);
    const other = (await select("insert into workspaces(name) values('Foreign skill fixture') returning id"))[0].id;
    const foreign = (await select("insert into skills(workspace_id,name,slug,instructions) values($1,'Other','other','Other workspace only') returning id", [other]))[0].id;
    assert.equal((await act({ action: "activateSkill", skillId: foreign, expectedVersion: 1 })).status, 400);
    assert.equal((await act({ action: "activateSkill", skillId, expectedVersion: 1 }, viewer.token)).status, 403);
    assert.equal((await act({ action: "activateSkill", skillId, onBehalfOf: sourceAgent, expectedVersion: 1 })).status, 400);
    const edited = await act({ action: "updateSkill", skillId, instructions: "Reviewed revision two.", toolGrants: [] });
    assert.equal(edited.status, 200, edited.data.error);
    assert.equal((await act({ action: "activateSkill", skillId })).status, 400);
    assert.equal((await act({ action: "activateSkill", skillId, expectedVersion: 1 })).status, 400);
    assert.equal((await select("select status from skills where id=$1", [skillId]))[0].status, "draft");
    const published = await act({ action: "activateSkill", skillId, expectedVersion: 2 });
    assert.equal(published.status, 200, published.data.error);
    const live = published.data.board.skills.find(s => s.id === skillId);
    assert.deepEqual([live.status, live.currentVersion, live.instructions, live.toolGrants], ["active", 2, "Reviewed revision two.", []]);
    assert.equal((await act({ action: "activateSkill", skillId, expectedVersion: 2 })).status, 400);
    assert.equal((await act({ action: "pauseSkill", skillId })).status, 200);
    assert.equal((await select("select status from skills where id=$1", [foreign]))[0].status, "draft");
    const history = await select("select type,detail from events where workspace_id=$1 and type in ('skill.imported','skill.activated') order by created_at", [workspace]);
    assert.deepEqual(history.map(row => row.type), ["skill.imported", "skill.activated"]);
    assert.ok(history.every(row => row.detail.includes(skillId) && !row.detail.includes("synthetic release note")));
  });

  await assertSkillHistory(t, { observer, http, workspace: owner.actor.workspaceId, owner: owner.token, viewer: viewer.token });
  await assertUsageHistory(t, { observer, http, base, workspace: owner.actor.workspaceId, token: viewer.token });

  await t.test("a Discord webhook is encrypted, outbound-only and delivered through the existing scoped board action", async () => {
    const workspace = owner.actor.workspaceId;
    const body = { action: "createChannel", name: "Fixture Discord", kind: "discord",
      target: "https://discord.com/api/webhooks/123456789012345678/synthetic_http_fixture" };
    const post = (token, fields) => http("/api/board", { method: "POST", token, workspace, body: fields });
    assert.equal((await post(viewer.token, body)).status, 403);
    assert.deepEqual(await select("select id from channels where workspace_id=$1 and kind='discord'", [workspace]), []);
    const rejected = await post(owner.token, { ...body, target: body.target + "?thread_id=bad" });
    assert.equal(rejected.status, 400);
    assert.ok(!JSON.stringify(rejected.data).includes("synthetic_http_fixture"));
    const saved = await post(owner.token, body);
    assert.equal(saved.status, 200);
    const id = saved.data.channelId;
    assert.ok(id);
    assert.ok(!("token" in saved.data));
    const [row] = await select("select target,token from channels where id=$1 and workspace_id=$2", [id, workspace]);
    assert.ok(row.target.startsWith("arova-webhook-v1:") && !row.target.includes("synthetic_http_fixture"));
    for (const board of [saved.data.board, (await http("/api/board", { token: viewer.token })).data]) {
      const c = board.channels.find(channel => channel.id === id);
      assert.equal(c.targetHost, "discord.com/…");
      assert.equal(c.token, null);
      const visible = JSON.stringify(board);
      assert.ok(!visible.includes("synthetic_http_fixture") && !visible.includes(row.token) && !visible.includes(row.target));
    }
    assert.equal((await http("/api/channels/" + row.token)).status, 404);
    assert.equal((await http("/api/channels/" + row.token, { method: "POST", body: { text: "Synthetic inbound." } })).status, 404);
    assert.equal((await post(viewer.token, { action: "testChannel", channelId: id })).status, 403);
    const sent = await post(owner.token, { action: "testChannel", channelId: id });
    assert.equal(sent.status, 200);
    assert.equal(sent.data.delivered.status, "DELIVERED");
    assert.deepEqual(await select("select direction,event,status from channel_deliveries where channel_id=$1 and workspace_id=$2", [id, workspace]),
      [{ direction: "out", event: "test", status: "DELIVERED" }]);
    assert.ok(!JSON.stringify(sent.data).includes("synthetic_http_fixture"));
    assert.equal((await post(owner.token, { action: "deleteChannel", channelId: id })).status, 200);
  });

  await t.test("immutable skill references survive explicit detail, rollback and full restore without reaching board/audit", async () => {
    const workspace = owner.actor.workspaceId;
    const act = async (body, token = owner.token) => { await delay(125); return http("/api/board", { method: "POST", token, workspace, body }); };
    const created = await act({ action: "importSkill", markdown: "---\nname: ref-proof\n---\nUse only reviewed content." });
    assert.equal(created.status, 200, created.data.error);
    const skillId = created.data.skillId;
    const file = { name: "handbook.md", text: "Private synthetic reference marker 4644. स्थानीय पाठ." };
    const put = (expectedVersion, files = [file], token = owner.token) => act({ action: "setSkillReferences", skillId, expectedVersion, files }, token);
    const get = (id, version) => http("/api/skills/references?" + new URLSearchParams({ workspace, skill: id, version: String(version) }), { token: viewer.token });
    assert.equal((await http("/api/export?mode=full&workspace=" + workspace, { token: owner.token })).data.version, 1);
    assert.equal((await put(1, [file], viewer.token)).status, 403);
    assert.equal((await put(1, [{ name: "../no.md", text: "x" }])).status, 400);
    await observer.query("alter table events add constraint fixture_ref_audit_failure check (type <> 'skill.references_updated') not valid");
    try {
      const refused = await put(1);
      assert.equal(refused.status, 400);
      assert.ok(!JSON.stringify(refused.data).includes(file.text));
      assert.equal((await get(skillId, 2)).status, 404, "late audit failure must roll back the new revision");
    } finally { await observer.query("alter table events drop constraint fixture_ref_audit_failure"); }
    const races = await Promise.all([put(1), put(1)]);
    assert.deepEqual(races.map(x => x.status).sort(), [200,400]);
    assert.deepEqual((await get(skillId, 2)).data.files, [file]);
    const detailUrl = base + "/api/skills/references?" + new URLSearchParams({ workspace, skill: skillId, version: "2" });
    const identity = { cookie: "arova_session=" + viewer.token };
    const privateHeaders = response => {
      assert.match(response.headers.get("cache-control"), /no-store/);
      assert.equal(response.headers.get("x-content-type-options"), "nosniff");
      assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    };
    const positive = await fetch(detailUrl, { headers: { ...identity, origin: base, "sec-fetch-site": "same-origin" } });
    assert.equal(positive.status, 200);
    privateHeaders(positive);
    assert.deepEqual((await positive.json()).files, [file]);
    for (const extra of [{ origin: "https://other.example.invalid" }, { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }]) {
      const response = await fetch(detailUrl, { headers: { ...identity, ...extra } });
      assert.equal(response.status, 403);
      privateHeaders(response);
      assert.ok(!(await response.text()).includes(file.text));
    }
    for (const key of ["workspace","skill","version"]) {
      const response = await fetch(detailUrl + "&" + key + "=duplicate", { headers: identity });
      assert.equal(response.status, 400);
      privateHeaders(response);
      assert.ok(!(await response.text()).includes(file.text));
    }
    assert.deepEqual((await get(skillId, 1)).data.files, []);
    const foreign = (await select("select id from skills where workspace_id <> $1 limit 1", [workspace]))[0].id;
    for (const [url, headers, status] of [
      [detailUrl, {}, 401],
      [base + "/api/skills/references?" + new URLSearchParams({ workspace, skill: foreign, version: "1" }), identity, 404],
      [base + "/api/skills/references?skill=" + skillId + "&version=2", identity, 409],
    ]) {
      const response = await fetch(url, { headers });
      assert.equal(response.status, status);
      privateHeaders(response);
      assert.ok(!(await response.text()).includes(file.text));
    }
    const board = (await http("/api/board", { token: viewer.token })).data;
    assert.equal(board.skills.find(x => x.id === skillId).referenceCount, 1);
    assert.ok(!JSON.stringify(board).includes(file.text));
    assert.ok(!JSON.stringify((await http("/api/export?mode=audit", { token: viewer.token })).data).includes(file.text));
    assert.equal((await act({ action: "activateSkill", skillId, expectedVersion: 2 })).status, 200);
    assert.equal((await put(2, [])).status, 400);
    assert.equal((await act({ action: "rollbackSkill", skillId, version: 1 })).status, 400);
    assert.equal((await act({ action: "updateSkill", skillId, instructions: "Reviewed successor.", toolGrants: [] })).status, 200);
    assert.deepEqual((await get(skillId, 3)).data.files, [file]);
    assert.equal((await act({ action: "pauseSkill", skillId })).status, 200);
    assert.equal((await act({ action: "rollbackSkill", skillId, version: 1 })).status, 200);
    assert.deepEqual((await get(skillId, 1)).data.files, []);
    const next = [{ name: "new.txt", text: "A distinct selected revision." }];
    assert.equal((await put(1, next)).data.version, 4);
    const exported = await fetch(base + "/api/export?mode=full&workspace=" + workspace, { headers: { cookie: `arova_session=${owner.token}` } });
    assert.equal(exported.status, 200);
    assert.equal(exported.headers.get("referrer-policy"), "strict-origin-when-cross-origin", "unrelated routes keep the global policy");
    const bytes = Buffer.from(await exported.arrayBuffer());
    const full = JSON.parse(bytes.toString("utf8"));
    assert.ok(bytes.length <= 32 * 1024 * 1024 && bytes.length > bytes.toString("utf8").length);
    assert.equal(full.version, 2);
    assert.equal(full.skills.find(x => x.id === skillId).exportedVersionCount, 4);
    // Pass exactly the emitted UTF-8 bytes, including formatting, through the real request ceiling.
    const restoredResponse = await fetch(base + "/api/import", { method: "POST", headers: { origin: base, cookie: `arova_session=${owner.token}`, [workspaceHeader]: workspace, "content-type": "application/json" }, body: bytes });
    const restored = {status: restoredResponse.status, data: await restoredResponse.json()};
    assert.equal(restored.status, 201, restored.data.error);
    const rows = await select("select s.status,s.current_version,v.version,v.tool_grants,v.reference_files from skills s join skill_versions v on v.skill_id=s.id where s.workspace_id=$1 and s.slug='ref-proof' order by v.version", [restored.data.workspaceId]);
    assert.deepEqual(rows.map(x => x.reference_files), [[], [file], [file], next]);
    assert.ok(rows.every(r => r.status === "draft" && r.current_version === 4 && r.tool_grants.length === 0));
    const oversized = (await select("insert into skills(workspace_id,name,slug,instructions) values($1,'Synthetic history ceiling','ceiling','minimal') returning id", [workspace]))[0].id;
    try {
      await observer.query("insert into skill_versions(skill_id,version,instructions) select $1,n,'minimal' from generate_series(1,5001) n", [oversized]);
      const refused = await http("/api/export?mode=full&workspace=" + workspace, { token: owner.token });
      assert.equal(refused.status, 422);
      assert.ok(!("skills" in refused.data) && !("skillVersions" in refused.data));
    } finally { await observer.query("delete from skills where id=$1 and workspace_id=$2", [oversized,workspace]); }
  });

  let mediaPath;
  await t.test("authorized media reads, viewer upload refusal and portable attachment omissions", async () => {
    const workspace = owner.actor.workspaceId;
    const makeForm = () => {
      const form = new FormData();
      form.append("files", new Blob(["Synthetic file evidence."], { type: "text/plain" }), "synthetic.txt");
      return form;
    };
    const upload = token => fetch(base + "/api/upload", {
      method: "POST",
      signal: AbortSignal.timeout(9000),
      headers: { origin: base, cookie: `arova_session=${token}`, [workspaceHeader]: workspace },
      body: makeForm(),
    });
    const denied = await upload(viewer.token);
    assert.equal(denied.status, 403);
    await denied.json();
    const response = await upload(owner.token);
    const result = await response.json();
    assert.equal(response.status, 200, result.error);
    assert.equal(result.attachments.length, 1);
    const [file] = result.attachments;
    assert.match(file.id, /^[0-9a-f-]{36}$/);
    assert.match(workspace, /^[0-9a-f-]{36}$/);
    t.after(() => unlink(`.data/attachments/${workspace}/${file.id}`));
    mediaPath = `/api/upload?id=${encodeURIComponent(file.id)}&name=${encodeURIComponent(file.name)}`;
    const media = await fetch(base + mediaPath, { signal: AbortSignal.timeout(9000), headers: { cookie: `arova_session=${viewer.token}` } });
    assert.equal(media.status, 200);
    assert.match(media.headers.get("cache-control") ?? "", /private, no-store/);
    assert.equal(await media.text(), "Synthetic file evidence.");
    const noSession = await http(mediaPath);
    assert.equal(noSession.status, 401);
    await observer.query("insert into messages(workspace_id,agent_id,role,content,attachments) values($1,$2,'user','Portable fixture message',$3)", [workspace, sourceAgent, JSON.stringify([file])]);
    const exported = await http(`/api/export?mode=full&workspace=${workspace}`, { token: viewer.token });
    assert.equal(exported.status, 200);
    assert.deepEqual(exported.data.attachmentCoverage, { bytesIncluded: false, omittedReferences: 1, affectedMessages: 1 });
    assert.deepEqual(exported.data.messages[0].attachments, []);
    assert.equal(exported.data.messages[0].metadata.arovaAttachmentOmission.count, 1);
    const serialized = JSON.stringify(exported.data);
    assert.ok(!serialized.includes(file.id) && !serialized.includes("Synthetic file evidence."));
  });

  await t.test("complete saved answer files are read-only, scoped, bounded and precision preserving", async () => {
    await assertAnswerFiles({ base, observer, workspace: owner.actor.workspaceId, seat: sourceAgent, ownerToken: owner.token, viewerToken: viewer.token });
  });

  await t.test("concurrent new sign-in and removal leave no usable session for the revoked workspace", async () => {
    const { workspaceId } = owner.actor;
    const [removed] = await overlap(
      () => governWorkspaceMembership(qa, workspaceId, owner.actor, owner.token, { kind: "remove", userId: viewer.actor.userId }),
      () => admission(qb, "Fixture viewer", viewerEmail),
    );
    assertGranted(removed);
    assert.deepEqual(await select("select count(*)::int as sessions from sessions where user_id=$1 and workspace_id=$2", [viewer.actor.userId, workspaceId]), [{ sessions: 0 }]);
    assert.equal((await http("/api/board", { token: viewer.token })).status, 401);
    assert.equal((await downloadAnswer(base, viewer.token, workspaceId, sourceAgent, answerRecord, "markdown")).status, 401);
    const readmission = await admission(qb, "Fixture viewer", viewerEmail);
    assert.equal(readmission.ok, false);
    assert.match(readmission.error, /access.*removed/);
  });

  await t.test("real dormant restore is atomic; explicit switch invalidates old and stale-workspace writes", async () => {
    const source = owner.actor;
    const plan = buildRestorePlan(restoreFixture);
    const before = await select("select count(*)::int as workspaces from workspaces");
    const beforeImported = await select("select count(*)::int as events from events where type='workspace.imported'");
    await assert.rejects(
      createRestoredWorkspace(qa, source, owner.token, { name: plan.name, timezone: plan.timezone, messageCount: plan.messages.length },
        async (tx, id) => { await persistRestorePlan(tx, id, plan); throw new Error("synthetic late persistence failure"); }),
      /synthetic late persistence failure/,
    );
    assert.deepEqual(await select("select count(*)::int as workspaces from workspaces"), before);
    assert.deepEqual(await select("select id from agents where id=$1", [plan.agents[0].id]), []);
    assert.deepEqual(await select("select count(*)::int as events from events where type='workspace.imported'"), beforeImported);

    const second = (await select("select expires_at from sessions where token_hash=$1", [hashSessionToken(owner.token)]))[0];
    const restored = await http("/api/import", { method: "POST", token: owner.token, workspace: source.workspaceId, body: restoreFixture });
    assert.equal(restored.status, 201, JSON.stringify(restored.data));
    const target = restored.data.workspaceId;
    assert.notEqual(target, source.workspaceId);
    assert.equal(restored.data.sourceWorkspaceId, source.workspaceId);
    assert.equal((await http("/api/board", { token: owner.token })).data.workspace.id, source.workspaceId);
    assert.deepEqual(await select("select paused_at is not null as paused from workspaces where id=$1", [target]), [{ paused: true }]);
    assert.deepEqual(await select("select status, capabilities->'tools' as grants from agents where workspace_id=$1", [target]), [{ status: "PAUSED", grants: [] }]);
    assert.deepEqual(await select("select enabled, next_run_at from routines where workspace_id=$1", [target]), [{ enabled: false, next_run_at: null }]);
    assert.deepEqual(await select("select kind, metadata from messages where workspace_id=$1", [target]), [{ kind: "message", metadata: {} }]);
    assert.deepEqual(await select("select count(*)::int as jobs from jobs where workspace_id=$1", [target]), [{ jobs: 0 }]);
    assert.deepEqual(await select("select type from events where workspace_id=$1", [target]), [{ type: "workspace.imported" }]);

    const switchOnce = () => http("/api/auth/workspace", { method: "POST", token: owner.token, workspace: source.workspaceId, body: { workspaceId: target } });
    const competitors = await Promise.all([switchOnce(), switchOnce()]);
    const [moved] = competitors.filter(response => response.status === 200);
    assert.equal(competitors.filter(response => response.status === 200).length, 1);
    assert.ok(competitors.some(response => [401, 403].includes(response.status)));
    const token = moved.cookie?.match(/^arova_session=([^;]+)/)?.[1];
    assert.ok(token && token !== owner.token);
    assert.match(moved.cookie, /HttpOnly/i);
    assert.deepEqual(await select("select expires_at from sessions where token_hash=$1", [hashSessionToken(token)]), [second]);
    assert.equal((await http("/api/board", { token: owner.token })).status, 401);
    const stale = await http("/api/board", { method: "POST", token, workspace: source.workspaceId, body: { action: "renameWorkspace", name: "Wrong context" } });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.code, "WORKSPACE_CHANGED");
    const scoped = await http("/api/board", { token });
    assert.equal(scoped.status, 200);
    assert.equal(scoped.data.workspace.id, target);
    assert.ok(scoped.data.agents.every(agent => agent.id !== sourceAgent));
    assert.equal((await http(mediaPath, { token })).status, 404);
  });

  await assertNativeIngress(t, base, observer);
});
