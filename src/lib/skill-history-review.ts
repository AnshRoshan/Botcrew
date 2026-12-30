import type { RevisionText } from "./skill-history.ts";

/** Compare only what the read API actually exposed, not effective grants or document bodies. */
export function revisionDifferences(a: RevisionText, b: RevisionText) {
  let firstLine: number | null = null;
  if (a.instructions !== b.instructions) {
    // Advance once over the shared prefix, including line breaks. Never build a quadratic text diff.
    let line = 1;
    for (let i = 0; i < Math.min(a.instructions.length, b.instructions.length); i++) {
      if (a.instructions[i] !== b.instructions[i]) break;
      if (a.instructions[i] === "\n") line++;
    }
    firstLine = line;
  }
  const ga = a.declaredGrants, gb = b.declaredGrants;
  const labels = !ga || !gb ? "Unavailable" :
    JSON.stringify(ga.labels) !== JSON.stringify(gb.labels) ? "Shown labels differ" :
    ga.omitted || gb.omitted ? "Shown labels match; entries omitted" : "Shown labels match";
  const fa = a.referenceDocuments, fb = b.referenceDocuments;
  const references = !fa || !fb ? "Unavailable" :
    fa.length === fb.length && fa.every((f, i) => f.name === fb[i].name && f.bytes === fb[i].bytes) ?
      "Names and sizes match" : "Names or sizes differ";
  return { firstLine, labels, references };
}
