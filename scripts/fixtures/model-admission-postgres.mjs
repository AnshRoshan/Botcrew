// Deployment smoke only: two real Node processes contend on one real PostgreSQL row.
// The only HTTP endpoint is the synthetic in-process loopback recorder.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { readdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";

const url = process.env.BOTCREW_ADMISSION_TEST_DB;
assert.ok(["db", "127.0.0.1"].some(host =>
  url === `postgresql://arova:arova_smoke_fixture@${host}:5432/arova_model_admission`),
"Only the dedicated disposable model-admission fixture is allowed");
const workspace = "ca110000-0000-4000-8000-000000000001";
const other = "ca110000-0000-4000-8000-000000000002";
const day = "to_char(statement_timestamp() at time zone 'UTC', 'YYYY-MM-DD')";
process.env.DATABASE_URL=url;
process.env.DAILY_MODEL_CALLS_LIMIT="2";
const { admissionFor, overQuota, recordUsage }=await import("../../src/lib/budget.ts");
const { requestCompletion, ModelAdmissionError }=await import("../../src/lib/model-gateway.ts");
const {pool}=await import("../../src/db/index.ts");

if(process.argv[2]==="attempt") {
  try {
    const port=Number(process.argv[3]);
    assert.ok(Number.isInteger(port) && port>0 && port<65536);
    const pid=(await pool.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    const go=once(process,"message");
    process.send({pid}); assert.deepEqual((await go)[0],"go");
    process.env.ADMISSION_FIXTURE_API_KEY="synthetic-fixture";
    const base=`http://127.0.0.1:${port}/v1`;
    try {
      await requestCompletion({
        profile:{name:"admission_fixture",label:"fixture",base,model:"fixture",modelPinned:true,configured:true},
        messages:[], stream:false, admitAttempt:admissionFor(workspace),
        fetchImpl:(target,init)=>{
          assert.equal(target,base+"/chat/completions"); assert.equal(init.method,"POST");
          return fetch(target,{...init,redirect:"error"});
        },
      });
      process.send({result:"posted"});
    } catch(error) {
      if (!(error instanceof ModelAdmissionError && error.exhausted && error.earlierAttempts===0)) throw error;
      process.send({result:"denied"});
    }
  } finally { await pool.end(); process.disconnect(); }
} else {
  const lock=new pg.Client({connectionString:url}); await lock.connect();
  const children=[]; let posts=0;
  const server=createServer((req,res)=>{
    assert.equal(req.method,"POST"); assert.equal(req.url,"/v1/chat/completions");
    posts++; req.resume(); res.writeHead(200,{"content-type":"application/json"}); res.end("{}");
  });
  async function deadline(p, label) {
    let id; const timeout=new Promise((_,reject)=>{id=setTimeout(()=>reject(Error(label)),10000);});
    try {return await Promise.race([p,timeout]);}finally{clearTimeout(id);}
  }
  try {
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public'")).rows[0].n,0,"refuse nonempty fixture");
    const migrations=(await readdir("drizzle")).filter(x=>/^\d{4}_.*\.sql$/.test(x)).sort();
    for(const migration of migrations) {
      if(migration==="0015_model_attempt_admissions.sql"){
        await pool.query("INSERT INTO workspaces(id,name) VALUES ($1,'Fixture A'), ($2,'Fixture B')",[workspace,other]);
        await pool.query(`INSERT INTO model_usage(workspace_id,provider,day,calls) VALUES($1,'admission_fixture',${day},1)`,[workspace]);
      }
      await pool.query(await readFile("drizzle/"+migration,"utf8"));
    }
    await new Promise((resolve,reject)=>server.once("error",reject).listen(0,"127.0.0.1",resolve));
    await lock.query("BEGIN");
    await lock.query(`SELECT 1 FROM model_usage WHERE workspace_id=$1 AND provider='admission_fixture' AND day=${day} FOR UPDATE`,[workspace]);
    const ready=[];
    for(let i=0;i<2;i++) {
      const child=fork(fileURLToPath(import.meta.url),["attempt",String(server.address().port)],{
        stdio:["ignore","inherit","inherit","ipc"],execArgv:["--import","./scripts/worker-hooks.mjs"],
        env:{NODE_ENV:"test",BOTCREW_ADMISSION_TEST_DB:url,PATH:process.env.PATH}
      });
      children.push(child);ready.push(once(child,"message"));
    }
    const pids=(await deadline(Promise.all(ready),"both fixture processes must start")).map(event=>event[0].pid);
    assert.equal(new Set(pids).size,2);
    const results=Promise.all(children.map(child=>once(child,"message")));
    for(const child of children)child.send("go");
    const until=Date.now()+7000;
    while(true) {
      const waiting=(await pool.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE pid=any($1::int[]) AND cardinality(pg_blocking_pids(pid))>0",[pids])).rows[0].n;
      if(waiting===2)break;
      assert.ok(Date.now()<until,"both independent database sessions must reach the locked counter");await delay(25);
    }
    await lock.query("COMMIT");
    assert.deepEqual((await deadline(results,"both attempts must finish")).map(x=>x[0].result).sort(),["denied","posted"]);
    assert.equal(posts,1);
    assert.deepEqual((await pool.query("SELECT calls,admitted_attempts FROM model_usage WHERE workspace_id=$1 AND provider='admission_fixture'",[workspace])).rows,[{calls:1,admitted_attempts:2}]);
    await recordUsage(workspace,"admission_fixture",7,3,true);
    assert.equal(await admissionFor(workspace)("admission_fixture"),false);
    assert.equal(await overQuota(workspace,{name:"admission_fixture"}),true);
    assert.equal(await admissionFor(workspace)("other_profile"),true);
    assert.equal(await admissionFor(other)("admission_fixture"),true);
    await pool.query("INSERT INTO model_usage(workspace_id,provider,day,calls,admitted_attempts) VALUES($1,'new_day',to_char((current_timestamp at time zone 'UTC')-interval '1 day','YYYY-MM-DD'),2,2)",[workspace]);
    assert.equal(await admissionFor(workspace)("new_day"),true);
    process.env.DAILY_MODEL_CALLS_LIMIT="0";
    assert.equal(await admissionFor(workspace)("admission_fixture"),true);
    assert.deepEqual((await pool.query("SELECT calls,input_tokens,output_tokens,admitted_attempts FROM model_usage WHERE workspace_id=$1 AND provider='admission_fixture'",[workspace])).rows,
      [{calls:2,input_tokens:7,output_tokens:3,admitted_attempts:2}]);
    console.log("PASS real PostgreSQL: one slot, two blocked processes, one synthetic completion POST; isolation, rollover, unlimited and observed counts");
  } finally {
    await lock.end();
    for(const child of children)if(child.exitCode===null)child.kill();
    if(server.listening){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
    await pool.end();
  }
}
