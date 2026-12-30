import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const workspace = "dc100000-0000-4000-8000-000000000001", foreign = "dc100000-0000-4000-8000-000000000002";
const stamp = "2030-02-02T12:00:00.000001Z";
test("actual POST requires workspace read access and consistency, limits the body, and never returns a made-up zero on DB failure",async()=>{
  const fixture={ok:true,workspaceId:workspace,modes:[] as string[],tx:0,read:0,fail:""};
  Object.assign(globalThis,{__runReviewFixture:fixture});
  const moduleUrl=(s:string)=>"data:text/javascript;base64,"+Buffer.from(s).toString("base64");
  const hooks=registerHooks({resolve(spec,ctx,next) {
    if(spec==="@/lib/workspace-access")return {shortCircuit:true,url:moduleUrl("export async function authorizeWorkspace(mode){const f=globalThis.__runReviewFixture;f.modes.push(mode);return {...f,status:401,error:'Sign in'};}")};
    if(spec==="@/db")return {shortCircuit:true,url:moduleUrl(`const f=globalThis.__runReviewFixture;export const db={async transaction(fn,cfg){
      if(cfg.accessMode!=='read only'||cfg.isolationLevel!=='repeatable read')throw Error('wrong transaction');
      f.tx++;if(f.fail==='timeout')throw Error('PRIVATE query',{cause:Object.assign(Error('canceling statement due to statement timeout'),{code:'57014'})});if(f.fail)throw Error('PRIVATE DB details');let calls=0;
      return fn({execute:async ()=>{if(calls++===0)return {rows:[]};f.read++;return {rows:[{id:null,since:'${stamp}',through:'${stamp}',excluded:'0'}]};}});}};`)};
    if(spec.startsWith("@/"))return {shortCircuit:true,url:new URL("../"+spec.slice(2)+".ts",import.meta.url).href};
    return next(spec,ctx);
  }});
  try {
    const {POST}=await import("../app/api/history/runs/route.ts");
    function post(body="window=24h", headers: Record<string,string>={}) {
      return POST(new Request("http://fixture/api/history/runs",{method:"POST",body,headers:{"content-type":"application/x-www-form-urlencoded","x-arova-workspace":workspace,...headers}}));
    }
    assert.equal((await post(undefined,{origin:"https://foreign.invalid"})).status,403);
    assert.equal((await post(undefined,{"content-type":"application/json"})).status,415);
    fixture.ok=false;assert.equal((await post()).status,401);fixture.ok=true;
    assert.equal((await post(undefined,{"x-arova-workspace":foreign})).status,409);
    assert.equal((await post(undefined,{"x-arova-workspace":""})).status,409);
    assert.equal((await post("window=7d&junk="+"x".repeat(1024))).status,413);
    assert.equal((await post("window=100d")).status,400);
    assert.equal((await post("window=24h&runId=bad")).status,400);
    assert.equal(fixture.tx,0);
    const zero=await post();assert.equal(zero.status,200);assert.equal(zero.headers.get("cache-control"),"private, no-store");
    const report=await zero.json();assert.equal(report.workspaceId,workspace);assert.equal(report.review.groups.length,5);
    assert.equal(fixture.read,1);
    fixture.fail="generic";const error=await post();assert.equal(error.status,503);assert.doesNotMatch(await error.text(),/PRIVATE|groups/);
    fixture.fail="timeout";const timeout=await post();assert.equal(timeout.status,504);
    assert.match(await timeout.text(),/timed out/);
    assert.ok(fixture.modes.every(mode=>mode==="read"));
  } finally { hooks.deregister(); }
});
