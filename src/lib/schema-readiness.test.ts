import { test } from "node:test";
import assert from "node:assert/strict";
import { AROVA_TABLES } from "./db-check.ts";
import {
  checkDatabaseConnectivity, checkDatabaseSchema, connectivityResponse, createReadinessProbe, readinessResponse, REQUIRED_SCHEMA_COLUMNS,
} from "./schema-readiness.ts";

test("schema readiness requirements cover the exact ownership manifest and current columns", () => {
  assert.deepEqual([...new Set(REQUIRED_SCHEMA_COLUMNS.map(c => c.table_name))].sort(), [...AROVA_TABLES].sort());
  assert.equal(new Set(REQUIRED_SCHEMA_COLUMNS.map(c => `${c.table_name}.${c.column_name}`)).size, REQUIRED_SCHEMA_COLUMNS.length);
  assert.ok(REQUIRED_SCHEMA_COLUMNS.some(c => c.table_name === "jobs" && c.column_name === "lease_until"));
  assert.ok(REQUIRED_SCHEMA_COLUMNS.some(c => c.table_name === "messages" && c.column_name === "attachments"));
  assert.ok(REQUIRED_SCHEMA_COLUMNS.some(c => c.table_name === "sessions" && c.column_name === "token_hash"));
  for (const column_name of ["expected_task_count", "available_task_count", "gate_threshold", "gate_require_complete", "gate_verdict"]) {
    assert.ok(REQUIRED_SCHEMA_COLUMNS.some(c => c.table_name === "suite_runs" && c.column_name === column_name));
  }
});

test("ready and unavailable responses expose only a generic boolean and prohibit client caching", async () => {
  for (const ready of [true, false]) {
    const response = readinessResponse(ready);
    assert.equal(response.status, ready ? 200 : 503);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { ok: ready });
  }
});

test("unconfigured, malformed connection string, and already-aborted probes fail closed", async () => {
  const controller = new AbortController();
  assert.equal(await checkDatabaseSchema(controller.signal, ""), false);
  // Invalid percent encoding throws while parsing connection config, before any network call.
  assert.equal(await checkDatabaseSchema(controller.signal, "postgresql://fixture:%ZZ@127.0.0.1:1/unused"), false);
  controller.abort();
  assert.equal(await checkDatabaseSchema(controller.signal, "postgresql://fixture:dummy@127.0.0.1:1/unused"), false);
});

test("legacy health keeps its 200/500 contract and returns only a non-cacheable boolean", async () => {
  for (const connected of [true, false]) {
    const response = connectivityResponse(connected);
    assert.equal(response.status, connected ? 200 : 500);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { ok: connected });
  }
});

test("legacy connectivity failure is bounded, coalesced and generic", async () => {
  const controller = new AbortController();
  assert.equal(await checkDatabaseConnectivity(controller.signal, ""), false);
  assert.equal(await checkDatabaseConnectivity(controller.signal, "postgresql://fixture:%ZZ@127.0.0.1:1/unused"), false);
  controller.abort();
  assert.equal(await checkDatabaseConnectivity(controller.signal, "postgresql://fixture:dummy@127.0.0.1:1/unused"), false);

  let calls = 0;
  let observed: AbortSignal | undefined;
  const probe = createReadinessProbe(signal => {
    calls++;
    observed = signal;
    return new Promise(resolve => signal.addEventListener("abort", () => resolve(false), { once: true }));
  }, 15, 1000);
  const responses = await Promise.all([probe(), probe()].map(async result => connectivityResponse(await result)));
  assert.equal(calls, 1);
  assert.equal(observed?.aborted, true);
  for (const response of responses) {
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { ok: false });
  }
});

test("overlapping probes share one check; a short cache expires and refreshes", async () => {
  let checks = 0;
  let now = 0;
  const probe = createReadinessProbe(async () => ++checks === 1, 1000, 50, () => now);
  assert.deepEqual(await Promise.all([probe(), probe(), probe()]), [true, true, true]);
  assert.equal(checks, 1);
  await new Promise(resolve => setImmediate(resolve));
  now = 49;
  assert.equal(await probe(), true);
  assert.equal(checks, 1);
  now = 50;
  assert.equal(await probe(), false);
  assert.equal(checks, 2);
});

test("probe errors cannot escape into the response", async () => {
  const probe = createReadinessProbe(async () => { throw new Error("sensitive fixture, not a user message"); }, 1000);
  assert.equal(await probe(), false);
});

test("deadline returns false, aborts, and prevents another client while the old check is stuck", async () => {
  let checks = 0;
  let signal: AbortSignal | undefined;
  let settle!: (value: boolean) => void;
  const probe = createReadinessProbe(s => {
    checks++;
    signal = s;
    return new Promise(resolve => { settle = resolve; });
  }, 15, 0);
  const first = probe();
  assert.equal(await first, false);
  assert.equal(signal?.aborted, true);
  assert.equal(await probe(), false);
  assert.equal(checks, 1);
  settle(true);
  await new Promise(resolve => setImmediate(resolve));
  const next = probe();
  assert.equal(checks, 1); // starts in a microtask
  await Promise.resolve();
  assert.equal(checks, 2);
  settle(true);
  assert.equal(await next, true);
});
