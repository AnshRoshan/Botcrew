import { test } from "node:test";
import assert from "node:assert/strict";
import { effectiveSkillGrants, savedSkillPrompt, skillAppliesTo, skillExport, skillImport, skillImportDraft, slugify, nextVersion } from "./saved-skills.ts";

/**
 * Spec 23 — saved skills. A skill is a capability bundle: instructions + tool grants + scope.
 * The effective grant is skill ∩ seat — a skill can never widen access; versions are immutable;
 * the portable payload is Markdown + frontmatter, not a bespoke DSL.
 */

const seatCaps = { tools: ["web_fetch", "save_note"], deniedTools: [], permissionMode: "act" };

test("effective grants are the intersection — a skill cannot escalate", () => {
  assert.deepEqual(effectiveSkillGrants(["web_fetch", "run_command"], seatCaps as never), ["web_fetch"]);
  assert.deepEqual(effectiveSkillGrants([], seatCaps as never), []);
});

test("scope decides who is offered a skill", () => {
  const org = { scope: "org", teamId: null, agentId: null };
  const team = { scope: "team", teamId: "t1", agentId: null };
  const seat = { scope: "seat", teamId: null, agentId: "a1" };
  assert.equal(skillAppliesTo(org, { teamId: "t9", id: "a9" }, true), true, "org scope reaches every seat");
  assert.equal(skillAppliesTo(team, { teamId: "t1", id: "a9" }, true), true);
  assert.equal(skillAppliesTo(team, { teamId: "t2", id: "a9" }, true), false, "another team's seat is out of scope");
  assert.equal(skillAppliesTo(seat, { teamId: "t1", id: "a1" }, true), true);
  assert.equal(skillAppliesTo(seat, { teamId: "t1", id: "a2" }, true), false);
  assert.equal(skillAppliesTo(org, { teamId: null, id: "a9" }, false), true, "bench seats still get org skills");
  assert.equal(skillAppliesTo(team, { teamId: null, id: "a9" }, false), false, "a bench seat gets no team skill");
});

test("the prompt section names the skill and its instructions, bounded", () => {
  const prompt = savedSkillPrompt([
    { name: "Vendor triage", instructions: "Check the status page first, then record a note.", grants: ["web_fetch"] },
  ], new Map([["web_fetch", true]]));
  assert.ok(prompt.includes("Vendor triage"));
  assert.ok(prompt.includes("Check the status page first"));
  assert.equal(savedSkillPrompt([], new Map()), "", "no skills, no section");
});

test("versions increment and never exceed the count of stored versions", () => {
  assert.equal(nextVersion(1, 1), 2);
  assert.equal(nextVersion(3, 3), 4);
});

test("slugify is stable and URL-safe", () => {
  assert.equal(slugify("Vendor Triage — Weekly!"), "vendor-triage-weekly");
  assert.equal(slugify("  A  B  "), "a-b");
});

test("export is markdown with frontmatter; import round-trips and refuses junk", () => {
  const md = skillExport({ name: "Vendor triage", description: "Watch the vendor.", scope: "org", instructions: "Check the page.", toolGrants: ["web_fetch"], version: 2 });
  assert.ok(md.startsWith("---"));
  assert.ok(md.includes("name: Vendor triage"));
  assert.ok(md.includes("Check the page."));
  const back = skillImport(md);
  assert.ok(back);
  assert.equal(back!.name, "Vendor triage");
  assert.deepEqual(back!.toolGrants, ["web_fetch"]);
  assert.equal(back!.version, 2);
  assert.equal(skillImport("not a skill at all"), null);
  assert.equal(skillImport("---\nname: X\nno closing fence"), null);
});

test("a Claude SKILL.md imports with allowed-tools mapped to grants", () => {
  const skill = skillImport("---\r\nname: Release notes\r\ndescription: How we write them\r\nallowed-tools: web_fetch, calc\r\n---\r\nCite the tag, list the fixes.");
  assert.ok(skill, "the Claude shape imports");
  assert.deepEqual(skill!.toolGrants, ["web_fetch", "calc"]);
});

test("portable skill metadata round-trips multiline text and frontmatter-like delimiters", () => {
  const original = {
    name: "Release: review\n---\nnotes",
    description: "First line\r\nscope: org\n---\nUnicode\u2028line and # tag.",
    scope: "team",
    instructions: "Check the deployment.\n\nRecord results.",
    toolGrants: ["web_fetch", "calc"],
    version: 4,
  };
  const markdown = skillExport(original);
  assert.equal(markdown.split(/\r?\n/).filter(line => line === "---").length, 2);
  assert.equal(markdown.includes("Unicode\u2028line"), false, "a metadata field never introduces an extra line separator");
  assert.ok(markdown.includes("tools: web_fetch, calc"), "ordinary grant lists stay in the existing portable format");
  assert.deepEqual(skillImport(markdown), original);
});

test("quoted scalar fields and JSON-style tool lists import without literal quote characters", () => {
  const skill = skillImport([
    "---",
    'name: "Release notes"',
    "description: 'Team''s checklist'",
    'scope: "seat"',
    'version: "3"',
    'allowed-tools: ["web_fetch", "calc"]',
    "---",
    "Check the tag.",
  ].join("\n"));
  assert.deepEqual(skill, { name: "Release notes", description: "Team's checklist", scope: "seat", version: 3, toolGrants: ["web_fetch", "calc"], instructions: "Check the tag." });
});

test("ambiguous grant entries stay individual metadata values rather than splitting into other grants", () => {
  const original = {
    name: "Review",
    description: "Check the source.",
    scope: "seat",
    instructions: "Review.",
    toolGrants: ["web_fetch, calc", "line\nbreak", "mcp:docs:search"],
    version: 1,
  };
  const imported = skillImport(skillExport(original));
  assert.ok(imported);
  assert.deepEqual(imported.toolGrants, original.toolGrants);
  assert.deepEqual(effectiveSkillGrants(imported.toolGrants, { tools: ["web_fetch", "calc", "mcp:docs:search"], deniedTools: [] }), ["mcp:docs:search"]);
});

test("unsupported or mixed-type structured grant lists fail closed rather than splitting", () => {
  for (const tools of ['["web_fetch", calc]', '["web_fetch", 1]', '["web_fetch"']) {
    const skill = skillImport(["---", "name: Review", "tools: " + tools, "---", "Read."].join("\n"));
    assert.ok(skill);
    assert.deepEqual(skill.toolGrants, []);
  }
});

test("a persisted import is content-only even when transport metadata requests authority", () => {
  const body = "Read [the reference](references/local.md). It is a literal link, not a file to load.";
  const markdown = ["---", "name: recurring-check", "description: Local instructions", "scope: seat",
    "allowed-tools: shell mail", "version: 21", "status: active", "workspaceId: elsewhere",
    "metadata:", "  name: nested-not-a-name", "---", body].join("\r\n");
  assert.deepEqual(skillImportDraft(markdown), {
    name: "recurring-check", description: "Local instructions", instructions: body,
    scope: "org", status: "draft", toolGrants: [], currentVersion: 1,
  });
});

test("imported text is not silently shortened or accepted from ambiguous metadata", () => {
  const file = (name: string, desc: string, body: string) => `---\nname: ${name}\ndescription: ${desc}\n---\n${body}`;
  const fit = file("x".repeat(120), "d".repeat(300), "i".repeat(4000));
  assert.equal(skillImportDraft(fit).instructions.length, 4000);
  for (const bad of [file("x".repeat(121), "", "x"), file("x", "d".repeat(301), "x"),
    file("x", "", "i".repeat(4001)), file("x", "", "i".repeat(8001)), file("x", "", "\0"),
    "---\nmetadata:\n  name: nested\n---\ntext", "---\nname: first\nname: second\n---\nbody",
    "---\nname: x\ndescription: >\n  unsupported block\n---\nbody", "---\nname: | # folded name\n  nested\n---\nbody",
    "---\nname: valid\ndescription: >-  # folded description\n  unsupported\n---\nbody", "---\nname: name\n---not-a-fence\nbody"]) assert.throws(() => skillImportDraft(bad));
});
