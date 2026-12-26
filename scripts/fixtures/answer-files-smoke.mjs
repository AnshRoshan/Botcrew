// Only called by the disposable, migrated, native auth acceptance fixture.
import assert from "node:assert/strict";
const id = n => "eed00000-0000-4000-8000-" + String(n).padStart(12, "0");
export const answerRecord = id(10);
async function read(base, token, workspace, fields) {
  const response = await fetch(base + "/api/history/search", {
    method: "POST", signal: AbortSignal.timeout(9000),
    headers: { origin: base, ...(token ? { cookie: `arova_session=${token}` } : {}), "x-arova-workspace": workspace },
    body: new URLSearchParams(fields),
  });
  assert.match(response.headers.get("cache-control") ?? "", /private, no-store/);
  return { status: response.status, data: await response.json() };
}
export const downloadAnswer = (base, token, workspace, subjectId, recordId, format, kind = "seat") =>
  read(base, token, workspace, { kind, subjectId, recordId, view: "artifact", format });

export async function assertAnswerFiles({ base, observer: db, workspace, seat, ownerToken, viewerToken }) {
  const otherWorkspace = id(1), otherSeat = id(2), dead = id(3), foreign = id(4), team = id(5);
  await db.query("insert into workspaces(id,name) values($1,'Other synthetic workspace')", [otherWorkspace]);
  for (const [target, ws] of [[otherSeat,workspace],[dead,workspace],[foreign,otherWorkspace]]) {
    await db.query("insert into agents(id,workspace_id,name,role) values($1,$2,'Synthetic file seat','Fixture')",[target,ws]);
  }
  await db.query("update agents set deleted_at=now() where id=$1",[dead]);
  await db.query("insert into teams(id,workspace_id,name) values($1,$2,'Synthetic team')",[team,workspace]);
  const json='{"id":90071992547409931234,"amount":1.2300}';
  const fenced='```json\n'+json+'\n```';
  const docs=[
    [10,workspace,seat,null,'assistant','message','<think>NEVER_REASON</think>'+fenced,{toolSecret:'NEVER_TOOL'}],
    [11,workspace,seat,null,'user','message',json,{}],
    [12,workspace,seat,null,'assistant','approval_request',json,{}],
    [13,workspace,seat,null,'assistant','message','<think>NEVER_UNFINISHED',{}],
    [14,workspace,seat,null,'assistant','message',json,{incomplete:true}],
    [15,workspace,seat,null,'assistant','message',json,{stopped:true}],
    [16,workspace,seat,null,'assistant','message','🟪'.repeat(16_384)+'x',{}],
    [17,workspace,dead,null,'assistant','message',json,{}],
    [18,otherWorkspace,foreign,null,'assistant','message',json,{}],
    [19,workspace,null,team,'assistant','message','# Complete\n'+'x'.repeat(9000),{}],
    [20,workspace,seat,null,'assistant','message',json+' '+json,{}],
  ];
  for(const [n,ws,agent,group,role,kind,content,meta] of docs) await db.query(
    "insert into messages(id,workspace_id,agent_id,team_id,role,kind,content,metadata,attachments) values($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    [id(n),ws,agent,group,role,kind,content,JSON.stringify(meta),JSON.stringify(n===10?[{name:'NEVER_FILE'}]:[])]);
  for (const token of [ownerToken,viewerToken]) {
    const file = (n, format="markdown", subject=seat, kind="seat") => downloadAnswer(base,token,workspace,subject,id(n),format,kind);
    const selected = (n) => read(base,token,workspace,{kind:"seat",subjectId:seat,recordId:id(n)});
    const available = await selected(10);
    assert.equal(available.status,200);
    assert.equal(available.data.record.formats,"markdown+json");
    assert.equal((await file(10)).data.artifact, fenced);
    assert.equal((await file(10,"json")).data.artifact,json);
    assert.equal((await selected(16)).data.record.formats,"too-large");
    assert.equal((await selected(20)).data.record.formats,"markdown");
    assert.equal((await file(20,"json")).data.artifact,null);
    const teamFile = await file(19,"markdown",team,"team");
    assert.equal(teamFile.data.artifact, "# Complete\n"+'x'.repeat(9000));
    for (const n of [11,12,13,14,15,16,17,18,19]) assert.equal((await file(n)).data.artifact,null);
    assert.equal((await file(10,"markdown",otherSeat)).data.artifact,null);
    assert.equal((await file(17,"markdown",dead)).data.artifact,null);
    assert.equal((await file(18,"markdown",foreign)).data.artifact,null);
  }
  assert.equal((await downloadAnswer(base,viewerToken,otherWorkspace,seat,answerRecord,"markdown")).status,409);
  assert.equal((await downloadAnswer(base,null,workspace,seat,answerRecord,"markdown")).status,401);
}
