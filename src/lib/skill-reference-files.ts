/** Inert text data. Filenames are labels, never paths. Text is never passed to models or tools. */
export type SkillReferenceFile = { name: string; text: string };
export const MAX_REFERENCE_FILES = 4;
export const MAX_REFERENCE_BYTES = 2048;
const utf8 = new TextEncoder();
const reserved = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./i;

export function isReferenceName(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9][a-z0-9_-]{0,47}\.(?:md|txt)$/i.test(value) && !reserved.test(value);
}

export function referenceFiles(value: unknown): SkillReferenceFile[] {
  if (!Array.isArray(value) || value.length > MAX_REFERENCE_FILES) throw new Error("Choose up to four reference documents.");
  const seen = new Set<string>();
  return value.map(item => {
    if (!item || typeof item !== "object" || Array.isArray(item) || Object.keys(item).some(key => key !== "name" && key !== "text")) throw new Error("A reference document needs only a name and text.");
    const { name, text } = item as Record<string, unknown>;
    if (!isReferenceName(name) || seen.has(name.toLowerCase())) throw new Error("Use distinct simple .md or .txt filenames, without paths.");
    if (typeof text !== "string" || !text.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text) || utf8.encode(text).length > MAX_REFERENCE_BYTES || new TextDecoder("utf-8", { ignoreBOM: true }).decode(utf8.encode(text)) !== text) throw new Error("Each reference must be valid text up to 2 KiB.");
    seen.add(name.toLowerCase());
    return { name, text };
  }).sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

export function sameReferenceFiles(a: unknown, b: unknown) {
  return JSON.stringify(referenceFiles(a)) === JSON.stringify(referenceFiles(b));
}
