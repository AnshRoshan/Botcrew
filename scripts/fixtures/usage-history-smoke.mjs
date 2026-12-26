import assert from "node:assert/strict";

// Called only by auth-postgres-smoke against its freshly migrated throwaway DB and local built app.
export async function assertUsageHistory(t, { observer, http, base, workspace, token }) {
  await t.test("viewer can download retained model usage with honest coverage and strict workspace isolation", async () => {
    const foreign = "ac000000-0000-4000-8000-000000000088";
    await observer.query("insert into workspaces(id,name,paused_at) values($1,'Synthetic usage fixture',now())", [foreign]);
    await observer.query(`insert into model_usage(workspace_id,provider,day,calls,input_tokens,output_tokens,estimated)
      values ($1,'alpha','2024-02-01',1,0,0,false),($1,'beta','2024-02-02',2,42,8,true),
             ($1,'outside','2024-02-03',9,99,99,false),($1,'https://secret.invalid/key','2024-02-05',1,1,2,false),($2,'other-workspace','2024-02-01',8,88,88,false)`, [workspace, foreign]);
    const route = "/api/usage/history", period = "&from=2024-02-01&through=2024-02-02";
    const path = route + "?workspace=" + workspace + period;
    assert.equal((await http(path)).status, 401);
    assert.equal((await http(route, { token })).status, 409);
    assert.equal((await http(route + "?workspace=" + foreign + period, { token })).status, 409);
    assert.equal((await http(path + "&workspace=" + foreign, { token })).status, 400);
    assert.equal((await http(path + "&through=2025-02-01", { token })).status, 400);
    const headers = { cookie: "arova_session=" + token };
    assert.equal((await fetch(base + path, { headers: { ...headers, "sec-fetch-site":"cross-site" } })).status, 403);
    assert.equal((await fetch(base + path, { headers: { ...headers, origin:"https://other.invalid" } })).status, 403);
    const res = await fetch(base + path, { headers }); assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    assert.match(res.headers.get("content-disposition") ?? "", /arova-model-usage-2024-02-01-2024-02-02\.json/);
    const report = await res.json();
    assert.deepEqual(report.rows, [
      { day:"2024-02-01", provider:"alpha", calls:1, inputTokens:0, outputTokens:0, tokenEvidence:"provider-reported" },
      { day:"2024-02-02", provider:"beta", calls:2, inputTokens:42, outputTokens:8, tokenEvidence:"includes-estimates" },
    ]);
    assert.deepEqual(report.totals, { calls:3, inputTokens:42, outputTokens:8, tokenEvidence:"includes-estimates" });
    const hidden = await http(route + "?workspace=" + workspace + "&from=2024-02-05&through=2024-02-05", { token });
    assert.equal(hidden.data.rows[0].provider, null); assert.equal(hidden.data.totals.calls, 1);
    assert.ok(!JSON.stringify(hidden.data).includes("secret.invalid"));
    const empty = await http(route + "?workspace=" + workspace + "&from=2024-01-01&through=2024-01-01", { token });
    assert.equal(empty.status, 200); assert.deepEqual(empty.data.rows, []); assert.equal(empty.data.totals, null);
    await observer.query(`insert into model_usage(workspace_id,provider,day,calls) select $1,'bulk-'||n,'2024-02-04',1 from generate_series(1,2049) n`, [workspace]);
    const over = await http(route + "?workspace=" + workspace + "&from=2024-02-04&through=2024-02-04", { token });
    assert.equal(over.status, 422); assert.equal(over.data.rows, undefined); assert.equal(over.data.totals, undefined);
  });
}
