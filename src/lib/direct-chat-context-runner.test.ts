import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import type { ChatAgent, Turn } from "./board-core.ts";
import type { ContextCoverage } from "./direct-chat-context.ts";
import { directContextLabel } from "./direct-context-label.ts";

const moduleUrl = (s: string) => "data:text/javascript;base64," + Buffer.from(s).toString("base64");
test("direct unary and SSE: bounded context, exact JSON bytes, and fail-closed admission", async () => {
  const workspace = "test-workspace", seatId = "test-seat";
  const state = { skills:"fixture skill", memory:"fixture memory", attachment:"नमस्ते \"text\"",
    history:[] as Turn[], stored:[] as {kind:string;metadata:{directContext?:ContextCoverage}}[], accounted:0, admissions:0, admit:true };
  const select = {from() {return this;}, where(predicate: SQL) {
    assert.deepEqual(new PgDialect().sqlToQuery(predicate).params,[workspace,seatId]);return this;
  }, orderBy(...order: SQL[]) {assert.equal(order.length,2);return this;}, limit(n:number) {
    assert.equal(n,65);return state.history.slice().reverse().slice(0,n);
  }};
  const db = { select:()=>select, insert:()=>({values:(v: typeof state.stored[number])=>({
    returning:async()=>{state.stored.push(v);return [{id:"stored",...v}];},
    then:(resolve: () => void)=>{state.stored.push(v);resolve();},
  })})};
  function admitAttempt(ws: string, provider: string) {
    assert.equal(ws, workspace);
    assert.equal(provider, "ctxfixture");
    state.admissions++;
    return state.admit;
  }
  Object.assign(globalThis, { __botcrewContextTest:{state,db,admitAttempt} });
  const fixture = "globalThis.__botcrewContextTest";
  const core = new URL("./board-core.ts",import.meta.url).href;
  const mapped: Record<string,string> = {
    "@/db":'export const db='+fixture+'.db;',
    "@/lib/board-payload":'export const board=async()=>({});',
    "@/lib/board-core":'export * from '+JSON.stringify(core)+'; export const peersOf=async()=>[],savedSkillsBlock=async()=>'+fixture+'.state.skills,recallMemories=async()=>({block:'+fixture+'.state.memory,provenance:{count:0}});',
    "@/lib/attachment-storage":'export const readStoredAttachment=async()=>Buffer.from('+fixture+'.state.attachment);',
    "@/lib/budget":'export const num=(_v,f)=>f,overQuota=async()=>false,recordUsage=async()=>'+fixture+'.state.accounted++,dailyCallLimit=()=>1,usageToday=async()=>[],admissionFor=ws=>async provider=>'+fixture+'.admitAttempt(ws,provider);',
    "@/lib/audit":'export const audit=async()=>{};',
    "@/lib/push":'export const sendPush=async()=>{};',
  };
  const hooks=registerHooks({resolve(spec,ctx,next) {
    if (spec in mapped) return {shortCircuit:true,url:moduleUrl(mapped[spec])};
    if (spec.startsWith("@/")) return {shortCircuit:true,url:new URL("../"+spec.slice(2)+".ts",import.meta.url).href};
    return next(spec,ctx);
  }});
  const env={PROVIDERS:"ctxfixture",CTXFIXTURE_BASE_URL:"http://context.invalid/v1",CTXFIXTURE_MODEL:"ctx-fixture",
    CTXFIXTURE_API_KEY:"test-only-no-provider-key", CTXFIXTURE_MAX_CONTEXT:"600",MODEL_MAX_TOKENS:"4096"};
  const old = Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));Object.assign(process.env,env);
  const previous=globalThis.fetch, bodies:string[]=[];
  globalThis.fetch=async(url,init)=>{
    assert(new URL(String(url)).hostname==="context.invalid"); // fixture only, never network
    if (String(url).endsWith("/models")) return Response.json({data:[{id:"ctx-fixture"}]});
    assert.equal(init?.method,"POST");const raw=String(init.body);bodies.push(raw);
    return JSON.parse(raw).stream
      ? new Response('data: {"choices":[{"delta":{"content":"fixture reply"}}]}\n\ndata: [DONE]\n\n')
      : Response.json({choices:[{message:{content:"fixture reply"}}]});
  };
  try {
    const {buildReply,streamReply}=await import("./chat-runner.ts");
    const {recentDirectHistory}=await import("./board-core.ts");
    const agent:ChatAgent={name:"Seat",id:seatId,workspaceId:workspace,status:"ACTIVE",createdAt:new Date(0),managerId:null,avatar:"bot",color:"blue",deletedAt:null,role:"Writer",instructions:"fixture instructions",teamId:null,provider:"ctxfixture",
      capabilities:{ tools:[], modelParams:{maxTokens:128} }};
    const now:Turn={role:"user",content:"current question",attachments:[{id:"upload",name:"inline.txt",mime:"text/plain",size:14}]};
    const older=Array.from({length:32},(_,i)=>[{role:"user",content:"question"+i},{role:"assistant",content:"R".repeat(160)}]).flat();
    state.history=[...older,now];
    async function runBoth() {
      const loaded=await recentDirectHistory(workspace,seatId);
      const unary=await buildReply(workspace,agent,loaded.history,loaded.earlierRowsNotLoaded);
      const wire=await streamReply(workspace,agent,seatId).text();
      const replies=wire.split("\n").filter(s=>s.startsWith("data: ")).map(s=>JSON.parse(s.slice(6))).filter(x=>x.type==="reply");
      assert.equal(replies.length,1,wire);
      return [unary,replies[0].reply] as typeof unary[];
    }
    for(const window of ["600","20000",""]) {
      process.env.CTXFIXTURE_MAX_CONTEXT=window;
      const before=bodies.length, admissions=state.admissions;
      const result=await runBoth();assert.equal(bodies.length-before,2);assert.equal(state.admissions-admissions,2);
      assert.deepEqual(JSON.parse(bodies[before]).messages,JSON.parse(bodies[before+1]).messages);
      const sent=JSON.parse(bodies[before]);assert.equal(sent.max_tokens,128);
      assert.match(sent.messages[0].content,/fixture instructions/);assert.match(sent.messages[0].content,/fixture skill/);
      assert.deepEqual(sent.messages[1],{role:"user",content:"fixture memory"});
      assert.equal(sent.messages.at(-1).content,"current question\n\n[Attached file: inline.txt]\n"+state.attachment);
      assert.equal(sent.messages[2].role,"user");
      for(const [i,reply] of result.entries()) {
        assert.equal(reply.kind,"message");const c=reply.metadata.directContext as ContextCoverage;
        assert.equal(c.window,Number(window)||8192);assert.equal(c.earlierRowsNotLoaded,true);assert.equal(c.orphanReplies,1);
        assert.equal(c.lastRequestBodyBytes,Buffer.byteLength(bodies[before+i]));assert.equal(c.outputReserve,128);
        assert.equal(c.keptExchanges+c.omittedExchanges,31);assert.equal(c.omittedExchanges>0,window==="600");
        assert(c.estimatedInput+c.outputReserve<=(Number(window)||8192));assert.match(directContextLabel(c)!,/Not provider token usage/);
      }
    }
    state.history=[now];process.env.CTXFIXTURE_MAX_CONTEXT="600";
    const before=bodies.length, charges=state.accounted, admissions=state.admissions;
    for(const excess of ["attachment","skill","memory","question","output"] as const) {
      state.attachment=excess==="attachment"?"猫".repeat(3000):"text";
      state.skills=excess==="skill"?"x".repeat(4000):"skill";state.memory=excess==="memory"?"x".repeat(4000):"mem";
      now.content=excess==="question"?"x".repeat(4000):"question";
      if(excess==="output")process.env.CTXFIXTURE_MAX_CONTEXT="127";
      for(const reply of await runBoth()){
        assert.equal(reply.kind,"provider_error");assert.match(reply.content,/direct reply was not sent/);
        const c=reply.metadata.directContext as ContextCoverage;assert.equal(c.earlierRowsNotLoaded,false);assert.equal(c.lastRequestBodyBytes,null);
      }
      assert.equal(bodies.length,before);assert.equal(state.accounted,charges);assert.equal(state.admissions,admissions);
    }
    process.env.CTXFIXTURE_MAX_CONTEXT="600";
    state.admit=false;
    for(const reply of await runBoth()) {
      assert.equal(reply.kind,"provider_error");
      assert.match(reply.content,/Daily model attempt limit reached.*No completion request was sent/);
      assert.equal(reply.metadata.directContext,undefined);
    }
    assert.equal(state.admissions,admissions+2);
    assert.equal(bodies.length,before);
    assert.equal(state.accounted,charges);
  } finally {
    globalThis.fetch=previous;hooks.deregister();Reflect.deleteProperty(globalThis,"__botcrewContextTest");
    for(const [k,v] of Object.entries(old)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
  }
});
