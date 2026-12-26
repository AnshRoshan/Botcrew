"use client";

import { useState } from "react";
import { referenceFiles, MAX_REFERENCE_BYTES, type SkillReferenceFile } from "@/lib/skill-reference-files";

type Props = { workspace: string; id: string; version: number; count: number; draft: boolean; disabled: boolean;
  save: (files: SkillReferenceFile[]) => Promise<boolean>; activate: () => void };
/** Remounted at every workspace/identity/version/status change. No reference read until requested. */
export function SkillReferencePanel({ workspace, id, version, count, draft, disabled, save, activate }: Props) {
  const [loaded, setLoaded] = useState<SkillReferenceFile[] | null>(count === 0 ? [] : null);
  const [edited, setEdited] = useState<SkillReferenceFile[] | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function load() {
    setPending(true); setError("");
    try {
      const query = new URLSearchParams({ workspace, skill: id, version: String(version) });
      const response = await fetch("/api/skills/references?" + query, { cache: "no-store" });
      if (!response.ok) throw new Error("Could not read these reference documents. Refresh and try again.");
      const body = await response.json();
      if (body.skillId !== id || body.version !== version) throw new Error("The requested skill revision changed.");
      setLoaded(referenceFiles(body.files));
    } catch (e) { setError(e instanceof Error ? e.message : "Reference documents unavailable."); } finally { setPending(false); }
  }
  const shown = edited ?? loaded;
  return <>
    {count > 0 && loaded === null && <button type="button" disabled={pending} onClick={load}>Read {count} reference document(s)</button>}
    {shown?.map(file => <div key={file.name}><strong>{file.name}</strong><pre>{file.text}</pre>
      {draft && !disabled && <button type="button" disabled={pending} onClick={() => setEdited(shown.filter(f => f.name !== file.name))}>Remove {file.name}</button>}
    </div>)}
    {draft && loaded !== null && !disabled && <details><summary>Edit reference documents</summary>
      <p>Save up to four local .md or .txt documents, 2 KiB each. They stay with this revision and are not sent to models.</p>
      <label>Add documents <input type="file" multiple accept=".md,.txt,text/plain,text/markdown" disabled={pending} onChange={async e => {
        const files = Array.from(e.currentTarget.files ?? []); e.currentTarget.value = "";
        if (!files.length) return;
        setPending(true); setError("");
        try {
          if (files.length + (shown?.length ?? 0) > 4 || files.some(f => f.size > MAX_REFERENCE_BYTES)) throw new Error("Choose up to four files total, 2 KiB per file.");
          const added = await Promise.all(files.map(async f => ({ name: f.name, text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await f.arrayBuffer()) })));
          setEdited(referenceFiles([...(shown ?? []), ...added]));
        } catch (e) { setError(e instanceof Error ? e.message : "Could not read this local file."); } finally { setPending(false); }
      }} /></label>
      {edited !== null && <><button type="button" disabled={pending} onClick={async () => { setPending(true); try { if (await save(edited)) { setLoaded(edited); setEdited(null); } } finally { setPending(false); } }}>Save reference revision</button>
        <button type="button" disabled={pending} onClick={() => setEdited(null)}>Discard reference edits</button></>}
    </details>}
    {draft && <button type="button" className="ghost" disabled={disabled || pending || loaded === null || edited !== null} onClick={activate}>Activate reviewed version</button>}
    {error && <p role="alert">{error}</p>}
  </>;
}
