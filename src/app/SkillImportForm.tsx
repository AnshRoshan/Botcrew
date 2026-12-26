"use client";

import { useState } from "react";
import { MAX_SKILL_MARKDOWN } from "@/lib/saved-skills";

/** Accept text only. Never fetch referenced paths or process files bundled alongside SKILL.md. */
export function SkillImportForm({ disabled, onImport }: {
  disabled: boolean;
  onImport: (markdown: string) => Promise<boolean>;
}) {
  const [markdown, setMarkdown] = useState("");
  const tooLong = markdown.length > MAX_SKILL_MARKDOWN;
  return <details>
    <summary>Import SKILL.md</summary>
    <div className="field">
      <label htmlFor="skill-import-markdown">Paste skill Markdown</label>
      <textarea id="skill-import-markdown" rows={6} disabled={disabled} value={markdown} onChange={e => setMarkdown(e.target.value)} aria-describedby="skill-import-help" />
      <p id="skill-import-help" className="hint">{tooLong ? "This file exceeds 8,000 characters. Shorten it before importing." : "Imports the name, description and instructions as an unpublished draft. Tool grants, scope and files are not imported. If you activate it later, the instructions apply across this workspace."}</p>
    </div>
    <button type="button" className="ghost" disabled={disabled || tooLong || !markdown.trim()} onClick={async () => { if (await onImport(markdown)) setMarkdown(""); }}>Import as draft</button>
  </details>;
}
