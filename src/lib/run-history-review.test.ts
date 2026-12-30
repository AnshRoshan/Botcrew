import test from "node:test";
import assert from "node:assert/strict";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { readRunReview } from "./run-history-query.ts";
import { outcomes, parseRunReview } from "./run-history-review.ts";

const id = "f1010000-0000-4000-8000-000000000001";
const ws = "f1010000-0000-4000-8000-000000000002";
const since = "2031-01-01T00:00:00.000001Z", through = "2031-01-02T00:00:00.000001Z";
const db = (rows: Record<string,unknown>[]) => {
  const queries: { sql: string; params: unknown[] }[] = [];
  return { queries, execute: async (q: SQL) => { queries.push(new PgDialect().sqlToQuery(q)); return { rows }; } };
};
test("only one known window and an optional exact run id are accepted", () => {
  const parse = (v: string) => parseRunReview(new URLSearchParams(v));
  assert.deepEqual(parse("window=7d"), {window:"7d"});
  assert.deepEqual(parse("window=24h&runId="+id), {window:"24h",runId:id});
  for (const v of ["","window=30d","window=24h&window=7d","window=7d&workspace="+ws,
    "window=7d&runId=null","window=7d&runId="+id+"&runId="+id]) assert.equal(parse(v),null);
});
test("empty is not unavailable; a bounded report keeps exact counts without exposing source text", async () => {
  const meta={since,through,excluded:"2"};
  const empty = await readRunReview(db([{...meta,id:null}]),ws,{window:"24h"});
  assert.deepEqual(empty.review, {window:"24h",from:since,through,undated:"2",groups:outcomes.map(outcome=>({outcome,total:"0",recent:[]}))});
  const r=db([{...meta,id,finished:through,outcome:"failed",total:"9007199254740993",title:"SECRET",summary:"SECRET"}]);
  const result=await readRunReview(r,ws,{window:"7d"});
  assert.deepEqual(result.review?.groups[1],{outcome:"failed",total:"9007199254740993",recent:[{id,outcome:"failed",completedAt:through}]});
  assert.doesNotMatch(JSON.stringify(result), /SECRET/);
  const q=r.queries[0]; assert.deepEqual(q.params,[ws,ws,5]); assert.match(q.sql,/168 hours/);
  assert.match(q.sql,/r.completed_at >= b.lo and r.completed_at <= b.hi/);assert.match(q.sql,/summary not like 'Sample run:%'/);
  await assert.rejects(readRunReview(db([]),ws,{window:"24h"}));
});
test("source lookup is re-scoped, sample-free, dated and generic on disappearance", async () => {
  const r=db([]);assert.deepEqual(await readRunReview(r,ws,{window:"24h",runId:id}),{source:null});
  const q=r.queries[0];assert.deepEqual(q.params,[ws,id]);assert.match(q.sql,/24 hours/);
  assert.match(q.sql,/r.workspace_id = \$1::uuid/);assert.match(q.sql,/r.id = \$2::uuid/);
  const one=db([{id,finished:since,outcome:"unclassified",status:"SECRET",summary:"SECRET"}]);
  assert.deepEqual(await readRunReview(one,ws,{window:"24h",runId:id}),{source:{id,completedAt:since,outcome:"unclassified"}});
  await assert.rejects(readRunReview(db([{id,finished:since,outcome:"secret"}]),ws,{window:"24h",runId:id}));
});
