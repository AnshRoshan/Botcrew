import { test } from "node:test";
import assert from "node:assert/strict";
import type { RevisionText } from "./skill-history.ts";
import { revisionDifferences } from "./skill-history-review.ts";

const empty: RevisionText = { version: 1, instructions: "", declaredGrants: { labels: [], omitted: 0 }, referenceDocuments: [] };

test("instruction comparison is exact even at EOF, across blank lines and for Unicode", () => {
  for (const [a, b, at] of [
    ["", "", null], ["a", "a\n", 1], ["a\n", "a\nb", 2], ["a\n\nb", "a\n\nc", 3],
    ["a\r\n", "a\n", 1], ["x\n😊", "x\n🙂", 2], ["\n".repeat(8191)+"a", "\n".repeat(8191)+"b", 8192],
  ] as const) {
    assert.equal(revisionDifferences({...empty, instructions:a}, {...empty, instructions:b}).firstLine, at);
  }
});

test("known metadata and omission boundaries never masquerade as effective permissions or file equality", () => {
  const r = { ...empty, declaredGrants: {labels:["calc"], omitted: 1}, referenceDocuments: [{name:"a.md",bytes:3}] };
  assert.deepEqual(revisionDifferences(r, r), { firstLine:null, labels:"Shown labels match; entries omitted", references:"Names and sizes match" });
  assert.equal(revisionDifferences(empty, r).labels, "Shown labels differ");
  assert.equal(revisionDifferences(empty, empty).labels, "Shown labels match");
  assert.equal(revisionDifferences(r, {...r, referenceDocuments:[{name:"a.md",bytes:4}]}).references, "Names or sizes differ");
  assert.deepEqual(revisionDifferences(empty, {...empty, declaredGrants:null, referenceDocuments:null}), { firstLine:null, labels:"Unavailable", references:"Unavailable" });
});
