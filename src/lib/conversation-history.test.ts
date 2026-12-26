import test from "node:test";
import assert from "node:assert/strict";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { historyRequest, readConversation, SCAN_SIZE, RECORD_CHUNK } from "./conversation-history.ts";
const A="21000000-0000-4000-8000-000000000001", S="21000000-0000-4000-8000-000000000002", C="21000000-0000-4000-8000-000000000003";
test("history search validates exact scope, literal terms and bounded record offset",()=>{
 for(const input of [{q:"x"},{q:"x".repeat(161)},{recordId:C,offset:"-1"},{q:"hi",recordId:C},{q:"hi",beforeId:"bad"}] as Record<string,string>[])assert.equal(historyRequest(new URLSearchParams({kind:"seat",subjectId:S,...input})).success,false);
 assert.equal(historyRequest(new URLSearchParams({kind:"team",subjectId:S,q:"_%"})).success,true);
});
test("cursor advances by scanned rows, even if a bounded page has no matches",async()=>{
 let bound:unknown[]=[];const rows=Array.from({length:SCAN_SIZE+1},(_,i)=>({id:String(i),snippet:i===SCAN_SIZE?"next window":null}));
 const reader={execute:async(q:SQL)=>{bound=new PgDialect().sqlToQuery(q).params;return {rows};}};
 let r=await readConversation(reader,A,{kind:"team",subjectId:S,q:"%_",beforeId:C});
 assert.deepEqual(r,{matches:[],scanned:SCAN_SIZE,next:String(SCAN_SIZE-1)});
 assert.ok(bound.includes(A));assert.ok(bound.includes(S));assert.ok(bound.includes(C));assert.ok(bound.includes("%_"));assert.ok(bound.includes(SCAN_SIZE+1));
 r=await readConversation({execute:async()=>({rows:[{id:C,text:"x",more:true}]})},A,{kind:"seat",subjectId:S,recordId:C,offset:0});
 assert.equal("record" in r&&r.record?.nextOffset,RECORD_CHUNK);
});

test("handoff is an explicit, single-conversation view with no search/cursor mixing",()=>{
  const request=(extra:Record<string,string>)=>historyRequest(new URLSearchParams({kind:"seat",subjectId:S,view:"handoff",...extra}));
  assert.ok(request({}).success);
  for(const extra of [{q:"secret"},{view:"all"},{recordId:C},{beforeId:C},{offset:"5"},{kind:"all"}] as Record<string,string>[])assert.equal(request(extra).success,false);
});
test("handoff is chronological, bounded and plain text; only projected fields and partial status leave the reader",async()=>{
  const rows=Array.from({length:21},(_,i)=>({role:i%2===0?"assistant":"user",createdAt:new Date(Date.UTC(2025,0,1,3,0,30-i)),text:i===0?"🟪".repeat(2001):i===1?"draft\u001b\u202e note":"row "+i,partial:i===1, secretMetadata:"NEVER_INCLUDE"}));
  const handoff=await readConversation({execute:async()=>({rows})},A,{kind:"seat",subjectId:S,view:"handoff"});
  assert.ok("handoff" in handoff && handoff.handoff);
  const text=handoff.handoff;
  assert.match(text,/Earlier messages are not included/);
  assert.ok(text.indexOf("row 19")<text.indexOf("row 10"));
  assert.ok(!text.includes("row 20")&&!text.includes("NEVER_INCLUDE"));
  assert.equal(text.match(/🟪/gu)?.length,2000);
  assert.match(text,/partial reply\ndraft note/);
  assert.match(text,/Message shortened/);
  assert.deepEqual(await readConversation({execute:async()=>({rows:[]})},A,{kind:"team",subjectId:S,view:"handoff"}),{kind:"team",subjectId:S,handoff:null});
});

test("only a scoped, explicitly selected record and known export format are accepted",()=>{
  const base={kind:"seat",subjectId:S,recordId:C,view:"artifact",format:"markdown"};
  for (const format of ["markdown","json"]) assert.ok(historyRequest(new URLSearchParams({...base,format})).success);
  for (const override of [{format:"html"},{view:"handoff"},{recordId:""},{offset:"8192"},{q:"any"},{beforeId:C}] as Record<string,string>[]) assert.equal(historyRequest(new URLSearchParams({...base,...override})).success,false);
});
test("a file is a complete projected answer, never a chunk or parsed number",async()=>{
  async function artifact(fileText:string|null,format:"markdown"|"json"){
    const r=await readConversation({execute:async()=>({rows:[{fileText,text:"not the full answer",secret:"never"}]})},A,{kind:"seat",subjectId:S,view:"artifact",recordId:C,format});
    assert.ok("artifact" in r);return r.artifact;
  }
  const json=String.raw` { "id": 90071992547409931234, "decimal": 0.0100, "x": "\\u0061" } `;
  assert.equal(await artifact(json,"json"),json);
  assert.equal(await artifact('```JSON\n'+json+'\n```',"json"),json);
  assert.equal(await artifact("null","json"),"null");
  for (const text of ["{} {}",'{"trailing":1,}',"Reply:\n{}","```json\n{}\n```\n```json\n{}\n```","\u202e{}"]) assert.equal(await artifact(text,"json"),null);
  assert.equal(await artifact("# A\n"+'x'.repeat(9000),"markdown"),"# A\n"+'x'.repeat(9000));
  assert.equal(await artifact("🟪".repeat(16_384),"markdown"),"🟪".repeat(16_384));
  for (const text of [null,"","\u001b[4m","🟪".repeat(16_384)+"x"]) assert.equal(await artifact(text,"markdown"),null);
});
