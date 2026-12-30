import { test } from "node:test";
import assert from "node:assert/strict";
import { dictationUnavailable } from "./dictation-availability.ts";

test("default microphone policy denial takes priority over missing capture APIs", () => {
  const policy = { allowsFeature: (name: string) => (assert.equal(name, "microphone"), false) };
  assert.match(dictationUnavailable({ featurePolicy: policy }, true, false, false) ?? "", /policy blocks/);
});

test("uninspectable policy never enables a microphone request", () => {
  for (const doc of [{}, { permissionsPolicy: { allowsFeature() { throw Error("unsupported"); } } }]) {
    assert.match(dictationUnavailable(doc, true, true, true) ?? "", /cannot verify/);
  }
});

test("secure context, recording APIs and a positive effective policy are all necessary", () => {
  const yes = { allowsFeature: () => true };
  const no = { allowsFeature: () => false };
  assert.match(dictationUnavailable({ permissionsPolicy: yes }, false, true, true) ?? "", /secure/);
  for (const [capture, record] of [[false, true], [true, false]]) {
    assert.match(dictationUnavailable({ permissionsPolicy: yes }, true, capture, record) ?? "", /does not support/);
  }
  assert.match(dictationUnavailable({ permissionsPolicy: no, featurePolicy: yes }, true, true, true) ?? "", /blocks/);
  assert.equal(dictationUnavailable({ permissionsPolicy: yes }, true, true, true), null);
  assert.equal(dictationUnavailable({ featurePolicy: yes }, true, true, true), null);
});
