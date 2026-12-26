import assert from "node:assert/strict";

export async function assertWorkspaceHistory({ base, pool, workspace, ownerToken, viewerToken }) {
  const id = i => "ce290000-0000-4000-8000-" + String(i).padStart(12, "0");
  const other = id(1), seat = id(2), team = id(3), retired = id(4), foreign = id(5);
  const term = "DISCOVERY_%";
  const post = async (fields, token = viewerToken, expected = workspace) => {
    const r = await fetch(base + "/api/history/search", { method: "POST", signal: AbortSignal.timeout(9000),
      headers: { origin: base, ...(token ? { cookie: "arova_session=" + token } : {}), "x-arova-workspace": expected },
      body: new URLSearchParams(fields) });
    return { status: r.status, data: await r.json() };
  };
  await pool.query("insert into workspaces(id,name) values($1,'Other discovery fixture')", [other]);
  try {
    for (const [s,w] of [[seat,workspace],[retired,workspace],[foreign,other]])
      await pool.query("insert into agents(id,workspace_id,name,role) values($1,$2,'Discovery seat','Fixture')",[s,w]);
    await pool.query("update agents set deleted_at=now() where id=$1", [retired]);
    await pool.query("insert into teams(id,workspace_id,name) values($1,$2,'Discovery team')",[team,workspace]);
    const add = (i,w,s,t,role,kind,text) => pool.query(`insert into messages
      (id,workspace_id,agent_id,team_id,role,kind,content,created_at,metadata) values
      ($1,$2,$3,$4,$5,$6,$7,'2035-01-02 04:15:02.123456Z','{"toolResult":"NEVERDISCLOSE"}')`, [id(i),w,s,t,role,kind,text]);
    await add(11,workspace,seat,null,"assistant","message","<think>NEVERDISCLOSE</think>Visible "+term);
    await add(12,workspace,null,team,"user","channel_post",term+" from team");
    await add(13,workspace,retired,null,"assistant","message",term);
    await add(14,other,foreign,null,"assistant","message",term);
    await add(15,workspace,foreign,null,"user","message",term); // inconsistent FK tenant
    await add(16,workspace,seat,null,"system","message",term);
    await add(17,workspace,seat,null,"assistant","approval_request",term);
    await add(18,workspace,seat,null,"assistant","message","<think><think>"+term);
    await add(19,workspace,seat,null,"assistant","message","<think>x</think>NEVERDISCLOSE<think>x</think>");
    await add(20,workspace,seat,null,"assistant","message","</think>NEVERDISCLOSE");
    await pool.query(`insert into messages(workspace_id,agent_id,role,content,created_at)
      select $1,$2,'user','recent fixture','2035-01-02 04:15:02.123457Z' from generate_series(1,65)`, [workspace,seat]);
    for (const token of [ownerToken,viewerToken]) {
      const first = await post({ scope:"workspace", q:term.toLowerCase() }, token);
      assert.equal(first.status,200); assert.equal(first.data.scanned,64);
      assert.deepEqual(first.data.matches,[]); assert.ok(first.data.next);
      const second = await post({ scope:"workspace", q:term, beforeId:first.data.next }, token);
      assert.equal(second.status,200);
      assert.deepEqual(second.data.matches.map(r => [r.id,r.kind,r.subjectId,r.subjectName]),
        [[id(12),"team",team,"Discovery team"],[id(11),"seat",seat,"Discovery seat"]]);
      assert.doesNotMatch(JSON.stringify(second.data),/NEVERDISCLOSE|metadata|attachments|<think>/i);
      for (const hit of second.data.matches) {
        const exact = await post({ kind:hit.kind, subjectId:hit.subjectId, recordId:hit.id }, token);
        assert.equal(exact.status,200); assert.ok(exact.data.record.text.includes(term));
      }
      const hidden = await post({ scope:"workspace", q:"NEVERDISCLOSE", beforeId:first.data.next }, token);
      assert.deepEqual(hidden.data.matches,[]);
    }
    for (const anchor of [id(13),id(14),id(15),id(16),id(17)]) {
      const r = await post({scope:"workspace",q:term,beforeId:anchor});
      assert.equal(r.status,200); assert.deepEqual(r.data.matches,[]); assert.equal(r.data.scanned,0);
    }
    assert.equal((await post({scope:"workspace",q:term},"")).status,401);
    assert.equal((await post({scope:"workspace",q:term},viewerToken,other)).status,409);
    assert.equal((await post({scope:"workspace",q:term,kind:"team",subjectId:team})).status,400);
    assert.equal((await post({scope:"workspace",q:term,view:"handoff"})).status,400);
  } finally {
    // Only isolated fixture-owned rows; later export and recovery tests start with their usual data.
    await pool.query("delete from agents where id=any($1::uuid[])",[[seat,retired,foreign]]);
    await pool.query("delete from teams where id=$1",[team]); await pool.query("delete from workspaces where id=$1",[other]);
  }
}
