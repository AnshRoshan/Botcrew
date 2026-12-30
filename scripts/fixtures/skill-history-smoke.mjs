import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

// Invoked only within the existing disposable authenticated PostgreSQL smoke harness.
export async function assertSkillHistory(t, { observer, http, workspace, owner, viewer }) {
  await t.test("inert, workspace-scoped skill revision listing and comparison", async () => {
    const foreign = randomUUID(), own = randomUUID(), other = randomUUID();
    await observer.query("INSERT INTO workspaces(id,name) VALUES ($1,'synthetic history fixture')", [foreign]);
    await observer.query("INSERT INTO skills(id, workspace_id, name, slug, instructions) VALUES ($1,$2,'fixture','revision-fixture','current'), ($3,$4,'foreign','revision-fixture','foreign')", [own,workspace,other,foreign]);
    await observer.query(`INSERT INTO skill_versions(skill_id,version,instructions,notes,tool_grants)
      SELECT $1,n,CASE WHEN n=13 THEN repeat('é',8193) ELSE '<tag> revision '||n END,'private-note','["private-grant"]'::jsonb FROM generate_series(1,13) n`, [own]);
    await observer.query("INSERT INTO skill_versions(skill_id,version,instructions) VALUES ($1,1,'other workspace'), ($1,2,'other workspace')", [other]);
    await observer.query("UPDATE skill_versions SET tool_grants=$1, reference_files=$2 WHERE skill_id=$3 AND version=12", [
      JSON.stringify(["calc","web_fetch","synthetic-secret-value"]), JSON.stringify([{name:"guide.md",text:"é body marker"}]), own,
    ]);
    await observer.query("UPDATE skill_versions SET tool_grants=$1, reference_files=$2 WHERE skill_id=$3 AND version=1", [
      JSON.stringify(["browser"]), JSON.stringify([{name:"other.txt",text:"body"}]), own,
    ]);
    await observer.query("UPDATE skill_versions SET tool_grants=$1 WHERE skill_id=$2 AND version=2", [JSON.stringify(Array(21).fill("calc")),own]);
    await observer.query("UPDATE skill_versions SET tool_grants=$1 WHERE skill_id=$2 AND version=3", [JSON.stringify(["x".repeat(8193)]),own]);
    await observer.query("UPDATE skill_versions SET tool_grants=$1, reference_files=$2 WHERE skill_id=$3 AND version=4", [
      JSON.stringify({not_an_array:"synthetic-secret-value"}), JSON.stringify([{name:"../fixture.txt",text:"body marker"}]), own,
    ]);
    const path = (id,suffix="") => "/api/skills/history?workspace=" + workspace + "&skill=" + id + suffix;
    const fingerprint = async () => (await observer.query("SELECT md5(string_agg(row_to_json(v)::text, '|' ORDER BY version)) AS digest FROM skill_versions v WHERE skill_id=$1", [own])).rows[0].digest;
    const state = await fingerprint();
    for (const token of [owner,viewer]) {
      const list = await http(path(own), {token}); assert.equal(list.status,200);
      const first = list.data; assert.deepEqual(first.revisions.map(r => r.version),[13,12,11,10,9,8,7,6,5,4]);
      assert.equal(first.nextBefore,4); assert.deepEqual(Object.keys(first.revisions[0]).sort(),["createdAt","version"]);
      const older = (await http(path(own,"&before=4"),{token})).data; assert.deepEqual(older.revisions.map(r=>r.version),[3,2,1]); assert.equal(older.nextBefore,null);
      const pair = await http(path(own,"&left=12&right=1"),{token}); assert.equal(pair.status,200);
      assert.deepEqual(pair.data, {skillId:own,comparison:[
        {version:12,instructions:"<tag> revision 12", declaredGrants:{labels:["calc","web_fetch"],omitted:1}, referenceDocuments:[{name:"guide.md",bytes:14}]},
        {version:1,instructions:"<tag> revision 1", declaredGrants:{labels:["browser"],omitted:0}, referenceDocuments:[{name:"other.txt",bytes:4}]},
      ]});
      const bounded = await http(path(own,"&left=2&right=3"),{token}); assert.equal(bounded.status,200);
      assert.deepEqual(bounded.data.comparison.map(r=>r.declaredGrants),[null,null]);
      const malformed = await http(path(own,"&left=4&right=1"),{token}); assert.equal(malformed.status,200);
      assert.deepEqual([malformed.data.comparison[0].declaredGrants,malformed.data.comparison[0].referenceDocuments],[null,null]);
      assert.doesNotMatch(JSON.stringify(pair.data),/synthetic-secret-value|body marker|private-note/);
      assert.equal((await http(path(own,"&left=13&right=1"),{token})).status,422);
      assert.equal((await http(path(other,"&left=1&right=2"),{token})).status,404);
      assert.deepEqual((await http(path(other),{token})).data.revisions,[]);
    }
    assert.equal(await fingerprint(),state);
    await observer.query("DELETE FROM skills WHERE id IN ($1,$2)", [own,other]);
    await observer.query("DELETE FROM workspaces WHERE id=$1",[foreign]);
  });
}
