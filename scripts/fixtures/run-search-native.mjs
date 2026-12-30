import assert from "node:assert/strict";

// This fixture uses only the isolated deployment-smoke PostgreSQL and HTTP app; no executions.
export async function assertRunSearch({ base, pool, workspace, ownerToken, viewerToken }) {
  const id = i => "ce310000-0000-4000-8000-" + String(i).padStart(12, "0");
  const other = id(1), seat = id(2), retired = id(3), foreign = id(4), term = "RUN_SEARCH_%";
  const post = async (fields, token = viewerToken, expected = workspace) => {
    const response = await fetch(base + "/api/history/search", { method: "POST", signal: AbortSignal.timeout(9000),
      headers: { origin: base, ...(token ? { cookie: "arova_session=" + token } : {}), "x-arova-workspace": expected },
      body: new URLSearchParams({ scope:"runs", ...fields }) });
    return { status:response.status, data:await response.json() };
  };
  await pool.query("insert into workspaces(id,name) values($1,'Other run search fixture')",[other]);
  try {
    for (const [agent,w] of [[seat,workspace],[retired,workspace],[foreign,other]])
      await pool.query("insert into agents(id,workspace_id,name,role) values($1,$2,'Run search fixture','Fixture')",[agent,w]);
    await pool.query("update agents set deleted_at=now() where id=$1",[retired]);
    const insert = (i,w,a,title,status) => pool.query(`insert into runs
      (id,workspace_id,agent_id,title,status,summary,started_at)
      values($1,$2,$3,$4,$5,'NEVER_RETURN_SUMMARY','2036-01-02 04:15:03.123456Z')`,
      [id(i),w,a,title,status]);
    await insert(11,workspace,seat,term+" fixture","QUEUED");
    await insert(12,workspace,seat,term+" "+"😀".repeat(600)+"NEVER_RETURN_TITLE_TAIL","FAILED");
    await insert(13,workspace,seat,term+" unknown","NEVER_RETURN_UNKNOWN_STATUS");
    await insert(14,other,foreign,term+" foreign","COMPLETED");
    // Independent foreign keys must not allow an inconsistent cross-tenant subject to become visible.
    await insert(15,workspace,foreign,term+" inconsistent tenant","COMPLETED");
    await insert(16,workspace,retired,term+" retired","FAILED");
    await pool.query(`insert into runs(workspace_id,agent_id,title,status,summary,started_at)
      select $1,$2,'Recent run fixture','RUNNING','NEVER_RETURN_SUMMARY','2036-01-02 04:15:03.123457Z' from generate_series(1,65)`,[workspace,seat]);
    const snapshot = await pool.query("select id,title,status,summary from runs where agent_id=$1 order by id",[seat]);
    for (const token of [ownerToken,viewerToken]) {
      const first = await post({q:term.toLowerCase()},token);
      assert.equal(first.status,200); assert.equal(first.data.scanned,64);
      assert.deepEqual(first.data.matches,[]); assert.ok(first.data.next);
      const second = await post({q:term,beforeId:first.data.next},token);
      assert.equal(second.status,200);
      assert.deepEqual(second.data.matches.map(r => [r.id,r.status,r.truncated]),[
        [id(13),"UNCLASSIFIED",false],[id(12),"FAILED",true],[id(11),"QUEUED",false],
      ]);
      assert.ok(second.data.matches.every(r => Object.keys(r).sort().join(",")==="agentId,id,startedAt,status,title,truncated" && r.agentId===seat));
      for (const hit of second.data.matches) {
        const exact = await post({agentId:seat,recordId:hit.id}, token);
        assert.equal(exact.status,200); assert.deepEqual(exact.data.record,hit);
      }
      const noRaw = await post({ q:"NEVER_RETURN",beforeId:first.data.next },token);
      assert.deepEqual(noRaw.data.matches,[]);
      assert.doesNotMatch(JSON.stringify(second.data),/NEVER_RETURN|foreign|retired|inconsistent tenant|summary|toolPayload|steps/);
      assert.equal([...second.data.matches.find(r => r.id===id(12)).title].length,512);
      const status = await post({q:"failed",beforeId:first.data.next},token);
      assert.deepEqual(status.data.matches.filter(r=>r.agentId===seat).map(r=>r.id),[id(12)]);
    }
    for (const anchor of [id(14),id(15),id(16)]) {
      assert.equal((await post({q:term,beforeId:anchor})).data.scanned,0);
      assert.equal((await post({agentId:anchor===id(16)?retired:foreign,recordId:anchor})).data.record,null);
    }
    assert.equal((await post({agentId:retired,recordId:id(11)})).data.record,null);
    assert.equal((await post({q:term},"")).status,401);
    assert.equal((await post({q:term},viewerToken,other)).status,409);
    assert.equal((await post({q:term,agentId:seat})).status,400);
    assert.deepEqual((await pool.query("select id,title,status,summary from runs where agent_id=$1 order by id",[seat])).rows,snapshot.rows);
    await pool.query("update runs set status='COMPLETED' where id=$1",[id(11)]);
    assert.equal((await post({agentId:seat,recordId:id(11)})).data.record.status,"COMPLETED");
    await pool.query("delete from runs where id=$1",[id(11)]);
    assert.equal((await post({agentId:seat,recordId:id(11)})).data.record,null);
  } finally {
    await pool.query("delete from agents where id=any($1::uuid[])",[[seat,retired,foreign]]);
    await pool.query("delete from workspaces where id=$1",[other]);
  }
}
