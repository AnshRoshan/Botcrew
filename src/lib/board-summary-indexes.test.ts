import assert from "node:assert/strict";
import test from "node:test";
import { boardSummaryIndexes } from "./board-summary-indexes.ts";

test("board summary indexes preserve existing window counts, zero defaults and first grouped skill row", () => {
  const sources = [{projectId:"two"},{projectId:"one"},{projectId:"two"}];
  const findings = [{projectId:"one"},{projectId:"one"}];
  const versions = [{skillId:"first",refs:3,count:4},{skillId:"first",refs:100,count:200},{skillId:"empty",refs:0,count:1}];
  const { sourceCounts, findingCounts, skillVersions } = boardSummaryIndexes(sources,findings,versions);
  for (const id of ["one","two","missing"]) {
    assert.equal(sourceCounts.get(id) ?? 0,sources.filter(r=>r.projectId===id).length);
    assert.equal(findingCounts.get(id) ?? 0,findings.filter(r=>r.projectId===id).length);
  }
  for (const id of ["first","empty","missing"]) {
    const old = versions.find(r=>r.skillId===id);
    assert.equal(skillVersions.get(id)?.refs ?? 0,old?.refs ?? 0);
    assert.equal(skillVersions.get(id)?.count ?? 0,old?.count ?? 0);
  }
});

test("summary aggregation touches each selected source, finding and version row once, irrespective of project and skill count", () => {
  let projectReads=0, skillReads=0;
  const records = (n: number) => Array.from({length:n},(_,i)=>({
    get projectId() { projectReads++; return "project-"+(i%200); }
  }));
  const versions=Array.from({length:1000},(_,i)=>({
    get skillId() { skillReads++; return "skill-"+i; }, refs:1,count:2,
  }));
  const {sourceCounts,findingCounts,skillVersions}=boardSummaryIndexes(records(500),records(500),versions);
  assert.equal(projectReads,1000);
  assert.equal(skillReads,1000);
  let sourceSum=0,findingSum=0,versionSum=0;
  for (let i=0;i<200;i++) {
    sourceSum+=sourceCounts.get("project-"+i) ?? 0;
    findingSum+=findingCounts.get("project-"+i) ?? 0;
  }
  for (let i=0;i<1000;i++) versionSum+=skillVersions.get("skill-"+i)?.count ?? 0;
  assert.deepEqual([sourceSum,findingSum,versionSum],[500,500,2000]);
  assert.equal(projectReads,1000);
  assert.equal(skillReads,1000);
});
