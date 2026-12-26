import test from "node:test";
import assert from "node:assert/strict";
import { referenceFiles, sameReferenceFiles } from "./skill-reference-files.ts";

test("reference documents are byte-bounded plain text from explicit unique basenames", () => {
  const safe = [{ name: "A.md", text: "x".repeat(2048) }, { name: "b.txt", text: "पाठ\nDetails" }];
  assert.deepEqual(referenceFiles(safe), safe);
  assert.ok(sameReferenceFiles(safe, [...safe].reverse()));
  for (const name of ["../secret.txt","a\\b.md","/a.md","source.js","NUL.txt","two.md.exe",".a.md"]) assert.throws(() => referenceFiles([{ name, text: "x" }]));
  for (const text of ["\u0000", "\u0001text", " ", "\ud800", "अ".repeat(683)]) assert.throws(() => referenceFiles([{ name: "a.md", text }]));
  for (const invalid of [null, {}, [...safe, {...safe[0], name:"a.MD"}], Array(5).fill(safe[0]), [{ ...safe[0], url: "https://example.invalid" }]]) assert.throws(() => referenceFiles(invalid));
});
