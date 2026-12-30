import test from "node:test";
import assert from "node:assert/strict";
import { skillHistory, HISTORY_PAGE, MAX_COMPARE_BYTES, type HistoryReader } from "./skill-history.ts";

const workspace = "00000000-0000-4000-8000-000000000001", skill = "00000000-0000-4000-8000-000000000002";
const base = "http://local.invalid/api/skills/history?workspace=" + workspace + "&skill=" + skill;
function fixture() {
  const calls: unknown[] = [];
  const reader: HistoryReader = {
    authorize: async () => { calls.push("auth"); return { ok: true, workspaceId: workspace }; },
    list: async (w, s, b) => { calls.push(["list", w, s, b]); return Array.from({length: HISTORY_PAGE+1}, (_, i) => ({ version: 60-i, createdAt: "2026-12-01T00:00:00.000Z", notes: "excluded" })); },
    compare: async (w, s, v) => { calls.push(["pair", w, s, v]); return v.slice().reverse().map(n => ({ version: n, instructions: "plain <b>" + n, notes: "excluded" })); },
  };
  const get = (extra = "", headers?: Record<string, string>) => skillHistory(new Request(base+extra, { headers }), reader);
  return { calls, reader, get };
}
test("metadata is seek-paged, field-allowlisted, private and never selects text", async () => {
  const { get, calls } = fixture(); const res = await get("&before=61");
  assert.equal(res.status,200);
  assert.equal(res.headers.get("cache-control"), "private, no-store"); assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  const body = await res.json(); assert.equal(body.revisions.length,10); assert.equal(body.nextBefore,51); assert.deepEqual(Object.keys(body.revisions[0]).sort(),["createdAt","version"]);
  assert.deepEqual(calls,["auth",["list",workspace,skill,61]]);
});
test("pair retains requested order and inert instruction text; exactly bounded UTF-8 is allowed", async () => {
  const { get, reader, calls } = fixture();
  assert.deepEqual((await (await get("&left=4&right=12")).json()).comparison, [{version:4, instructions:"plain <b>4", declaredGrants:null, referenceDocuments:null},{version:12,instructions:"plain <b>12",declaredGrants:null,referenceDocuments:null}]);
  assert.deepEqual(calls, ["auth",["pair",workspace,skill,[4,12]]]);
  reader.compare = async () => [{version:1,instructions:"é".repeat(MAX_COMPARE_BYTES / 2)}, {version:2,instructions:"second"}];
  assert.equal((await get("&left=2&right=1")).status,200);
});
test("invalid, stale, cross-site and unauthenticated requests reject without revision reads", async () => {
  const { get, calls, reader } = fixture();
  for (const q of ["&left=1","&right=2","&left=1&right=1","&left=01&right=2","&before=1&left=1&right=2","&before=2147483648","&before=0","&skill=x","&before=","&other=1"]) assert.equal((await get(q)).status,400,q);
  assert.equal((await get("", { origin:"https://foreign.invalid" })).status,403);
  assert.equal((await get("", {"sec-fetch-site":"same-site"})).status,403);
  assert.equal((await skillHistory(new Request(base.replace(workspace,skill)), reader)).status,409);
  reader.authorize = async () => ({ok:false, status:401,error:"Sign in"});
  assert.equal((await get()).status,401);
  assert.ok(calls.every(call => call === "auth"));
});
test("too-large, missing or failed reads never leak either text or database errors", async () => {
  const { get, reader } = fixture(); const q="&left=2&right=1";
  for (const s of [null,"é".repeat(MAX_COMPARE_BYTES/2 + 1)]) {
    reader.compare=async()=>[{version:2,instructions:"unreturned"}, {version:1,instructions:s}];
    const res=await get(q); assert.equal(res.status,422); assert.doesNotMatch(await res.text(),/unreturned|é/);
  }
  reader.compare=async()=>[{version:1,instructions:"unreturned"}]; assert.equal((await get(q)).status,404);
  reader.compare=async()=>{throw new Error("private db value");}; const res=await get(q);
  assert.equal(res.status,500); assert.doesNotMatch(await res.text(),/private db value/);
});
test("empty or final page has no continuation and does not leak skill existence across workspaces",async()=>{
  const {get,reader}=fixture(); reader.list=async()=>[]; assert.deepEqual(await (await get()).json(),{skillId:skill,revisions:[],nextBefore:null});
  reader.list=async()=>[{version:1,createdAt:"2026-12-01T00:00:00.000Z"}]; assert.equal((await (await get()).json()).nextBefore,null);
});

test("recognized declarations and safe reference names/lengths only; unknown labels and bodies are not echoed", async () => {
  const { get, reader } = fixture();
  reader.compare = async () => [
    {version:1, instructions:"one", grantLabels:["web_fetch", "calc", "calc", "secret-fixture-value", null, { nested: "hidden" }],
      referenceMetadata:[{name:"guide.md", bytes:5},{name:"A.txt",bytes:2048}], notes:"hidden"},
    {version:2, instructions:"two", grantLabels:["browser"], referenceMetadata:[]},
  ];
  const res = await get("&left=2&right=1");
  assert.deepEqual(await res.json(), {skillId:skill,comparison:[
    {version:2, instructions:"two", declaredGrants:{labels:["browser"],omitted:0}, referenceDocuments:[]},
    {version:1, instructions:"one", declaredGrants:{labels:["calc","web_fetch"],omitted:3}, referenceDocuments:[{name:"A.txt",bytes:2048},{name:"guide.md",bytes:5}]},
  ]});
});
test("malformed metadata stays unavailable without breaking instruction comparison", async () => {
  const { get, reader } = fixture(), q="&left=1&right=2";
  for (const metadata of [[], /* empty is valid */ [{name:"../secret.md",bytes:1}], [{name:"a.md",bytes:2049}], [{name:"a.md",bytes:1,text:"private-body"}], [{name:"a.md",bytes:1},{name:"A.md",bytes:1}], Array(5).fill({name:"a.md",bytes:1}), [{name:"CON.txt",bytes:1}]]) {
    reader.compare = async () => [
      {version:1,instructions:"one",grantLabels:Array(21).fill("calc"),referenceMetadata:metadata},
      {version:2,instructions:"two",grantLabels:[],referenceMetadata:null},
    ];
    const res=await get(q); assert.equal(res.status,200);
    const {comparison}=await res.json(); assert.equal(comparison[0].declaredGrants,null); assert.deepEqual(comparison[0].referenceDocuments,metadata.length ? null : []);
    assert.deepEqual(comparison[1].declaredGrants,{labels:[],omitted:0});
  }
});
