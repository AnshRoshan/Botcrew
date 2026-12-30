// Called only by the disposable, authenticated PostgreSQL acceptance suite.
import assert from "node:assert/strict";
import { drizzle } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { readRunReview } from "../../src/lib/run-history-query.ts";

export async function assertRunReview({base,pool,workspace,ownerToken,viewerToken}) {
  const id=n=>"bef01600-0000-4000-8000-"+String(n).padStart(12,"0");
  const remote=id(1),seat=id(2),away=id(3),localId=id(4),sample=id(5),remoteId=id(6),old=id(7);
  const send=async(fields,token=viewerToken,scope=workspace)=>{
    const response=await fetch(base+"/api/history/runs",{method:"POST",body:new URLSearchParams(fields),
      headers:{origin:base,"x-arova-workspace":scope,...(token?{cookie:"arova_session="+token}:{})},signal:AbortSignal.timeout(9000)});
    return {status:response.status,data:await response.json()};
  };
  const report=(window)=>send({window}).then(x=>{assert.equal(x.status,200);return x.data.review;});
  const total=(r,k)=>BigInt(r.groups.find(g=>g.outcome===k).total);
  const first=await report("24h"), firstWeek=await report("7d");
  await pool.query("insert into workspaces(id,name) values($1,'Synthetic run review')",[remote]);
  try {
    for(const [s,w] of [[seat,workspace],[away,remote]])await pool.query("insert into agents(id,workspace_id,name,role) values($1,$2,'Fixture seat','Fixture')",[s,w]);
    const add=(i,w,s,status,interval,summary)=>pool.query(`insert into runs(id,workspace_id,agent_id,title,status,summary,completed_at)
      values($1,$2,$3,'PRIVATE-RUN-TITLE',$4,$5,now()+$6::interval)`,[i,w,s,status,summary,interval]);
    await pool.query(`insert into runs(workspace_id,agent_id,title,status,summary,completed_at)
      select $1,$2,'PRIVATE-RUN-TITLE','FAILED','PRIVATE-RUN-SUMMARY',now()-interval '1 hour' from generate_series(1,65)`,[workspace,seat]);
    await add(localId,workspace,seat,"CANCELLED","-1 hour","PRIVATE-RUN-SUMMARY");
    await add(old,workspace,seat,"TIMED_OUT","-48 hours","PRIVATE-RUN-SUMMARY");
    await add(sample,workspace,seat,"FAILED","-1 hour","Sample run: never expose");
    await add(remoteId,remote,away,"FAILED","-1 hour","PRIVATE-OTHER");
    await add(id(8),workspace,seat,"ODD_PRIVATE_STATUS","-1 hour","PRIVATE-RUN-SUMMARY");
    await add(id(9),workspace,seat,"COMPLETED",null,"PRIVATE-RUN-SUMMARY");
    const before=await pool.query("select count(*)::text as n, md5(string_agg(to_jsonb(r)::text,'' order by id)) as digest from runs r where agent_id in($1,$2)",[seat,away]);
    const daily=await report("24h"),week=await report("7d");
    assert.equal(total(daily,"failed")-total(first,"failed"),65n);
    assert.equal(total(daily,"cancelled")-total(first,"cancelled"),1n);
    assert.equal(total(daily,"unclassified")-total(first,"unclassified"),1n);
    assert.equal(total(daily,"timed_out"),total(first,"timed_out"));
    assert.equal(total(week,"timed_out")-total(firstWeek,"timed_out"),1n);
    assert.equal(BigInt(daily.undated)-BigInt(first.undated),1n);
    assert.equal(daily.groups.find(x=>x.outcome==="failed").recent.length,5);
    assert.doesNotMatch(JSON.stringify(daily),/PRIVATE|Sample run:|ODD_/);
    for(const token of [viewerToken,ownerToken]){
      const source=await send({window:"24h",runId:localId},token);assert.equal(source.status,200);
      assert.deepEqual(Object.keys(source.data.source).sort(),["completedAt","id","outcome"]);
      assert.equal(source.data.source.id,localId);assert.equal(source.data.source.outcome,"cancelled");
      for(const runId of [sample,remoteId,old,id(9)]) assert.equal((await send({window:"24h",runId},token)).data.source,null);
    }
    assert.equal((await send({window:"7d"},"")).status,401);
    assert.equal((await send({window:"7d"},viewerToken,remote)).status,409);
    const after=await pool.query("select count(*)::text as n, md5(string_agg(to_jsonb(r)::text,'' order by id)) as digest from runs r where agent_id in($1,$2)",[seat,away]);
    assert.deepEqual(after.rows,before.rows);
    // Use the real production query at a stable DB transaction timestamp. A browser clock
    // cannot test single-microsecond boundaries or deterministic ties reliably.
    await drizzle(pool).transaction(async tx=>{
      for(const [i,offset] of [[21,"-24 hours"],[22,"0 seconds"],[23,"-24 hours -1 microsecond"],[24,"1 microsecond"]]){
        await tx.execute(sql`insert into runs(id,workspace_id,agent_id,title,status,summary,completed_at)
          values(${id(i)},${remote},${away},'Private','TIMED_OUT','Hidden',transaction_timestamp()+${offset}::interval)`);
      }
      const {review}=await readRunReview(tx,remote,{window:"24h"});
      assert.equal(total(review,"timed_out"),2n);
      assert.deepEqual(review.groups.find(g=>g.outcome==="timed_out").recent.map(r=>r.id),[id(22),id(21)]);
      assert.equal(review.groups.find(g=>g.outcome==="timed_out").recent[0].completedAt,review.through);
      assert.equal(review.groups.find(g=>g.outcome==="timed_out").recent[1].completedAt,review.from);
    });
    await pool.query("delete from runs where id=$1",[localId]);
    assert.equal((await send({window:"24h",runId:localId})).data.source,null);
  } finally {
    await pool.query("delete from agents where id=any($1::uuid[])",[[seat,away]]);
    await pool.query("delete from workspaces where id=$1",[remote]);
  }
}
