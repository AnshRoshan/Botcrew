"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useSearchPreviewFocus } from "./useSearchPreviewFocus";
import styles from "./RecordSearch.module.css";
import { expectedWorkspaceHeaders } from "@/lib/workspace-context";

type MemoryInfo = { id: string; teamId: string; teamName: string; kind: "note" | "decision" | "glossary";
  createdAt: string; state: "recorded" | "superseded" | "expired" | "not-yet-valid" };
type Hit = MemoryInfo & { snippet: string };
type Page = { matches: Hit[]; next: string | null; scanned: number };
type RecordPreview = MemoryInfo & { text: string; truncated: boolean };
const failure = "Saved team memories could not be read. Refresh or try again.";
const obj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object";
const uuid = (v: unknown): v is string => typeof v === "string" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(v);
const states = { recorded: "Saved record", superseded: "Superseded", expired: "Expired", "not-yet-valid": "Not yet valid" } as const;
function memoryInfo(v: unknown): MemoryInfo {
  if (!obj(v) || !uuid(v.id) || !uuid(v.teamId) || typeof v.teamName !== "string" ||
      (v.kind !== "note" && v.kind !== "decision" && v.kind !== "glossary") ||
      (v.state !== "recorded" && v.state !== "superseded" && v.state !== "expired" && v.state !== "not-yet-valid") ||
      typeof v.createdAt !== "string" || !Number.isFinite(Date.parse(v.createdAt))) throw Error(failure);
  return { id: v.id, teamId: v.teamId, teamName: v.teamName, kind: v.kind, createdAt: v.createdAt, state: v.state };
}
function pageOf(v: Record<string, unknown>): Page {
  if (!Array.isArray(v.matches) || typeof v.scanned !== "number" || !Number.isSafeInteger(v.scanned) ||
      v.scanned < 0 || v.scanned > 64 || v.matches.length > v.scanned || (v.next !== null && !uuid(v.next))) throw Error(failure);
  const matches = v.matches.map((hit: unknown): Hit => {
    if (!obj(hit) || typeof hit.snippet !== "string") throw Error(failure);
    return { ...memoryInfo(hit), snippet: hit.snippet };
  });
  return { matches, scanned: v.scanned, next: v.next };
}

export function TeamMemorySearch({ workspaceId }: { workspaceId: string }) {
  const field = useId(), previewId = useId();
  const active = useRef<AbortController | null>(null);
  const [q, setQ] = useState(""), [busy, setBusy] = useState(false), [notice, setNotice] = useState("");
  const [page, setPage] = useState<Page | null>(null), [selected, setSelected] = useState<RecordPreview | null>(null);
  // The parent also keys ConversationSearch by workspace/account/conversation generation.
  const inputRef = useRef<HTMLInputElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const previewFocus = useSearchPreviewFocus(selected?.id, inputRef, headingRef);
  useEffect(() => () => active.current?.abort(), []);
  function reset(value: string) {
    active.current?.abort(); active.current = null;
    setQ(value); setBusy(false); setNotice(""); setPage(null); setSelected(null);
  }
  async function read(fields: Record<string, string>, consume: (data: Record<string, unknown>) => void) {
    active.current?.abort();
    const current = new AbortController(); active.current = current;
    setBusy(true); setNotice("");
    try {
      const r = await fetch("/api/history/search", { method: "POST", headers: expectedWorkspaceHeaders(workspaceId),
        body: new URLSearchParams({ scope: "team-memories", ...fields }), signal: current.signal, cache: "no-store" });
      if (!r.ok) throw Error(failure);
      const data: unknown = await r.json();
      if (current.signal.aborted || active.current !== current) return;
      if (!obj(data) || data.workspaceId !== workspaceId || data.scope !== "team-memories") throw Error(failure);
      consume(data);
    } catch {
      if (active.current === current && !current.signal.aborted) {
        previewFocus.unavailable(); setPage(null); setSelected(null); setNotice(failure);
      }
    } finally {
      if (active.current === current && !current.signal.aborted) { active.current = null; setBusy(false); }
    }
  }
  function search(beforeId?: string) {
    const term = q.trim();
    if (term.length < 2 || term.length > 160) return;
    setSelected(null); setPage(null);
    void read({ q: term, ...(beforeId ? { beforeId } : {}) }, data => setPage(pageOf(data)));
  }
  function open(hit: Hit) {
    setSelected(null);
    void read({ teamId: hit.teamId, recordId: hit.id }, data => {
      if (data.record === null) {
        previewFocus.unavailable(); setPage(null); setNotice("This saved memory is no longer available."); return;
      }
      const r = data.record, info = memoryInfo(r);
      if (!obj(r) || info.id !== hit.id || info.teamId !== hit.teamId || typeof r.text !== "string" ||
          typeof r.truncated !== "boolean") throw Error(failure);
      setSelected({ ...info, text: r.text, truncated: r.truncated });
    });
  }
  function closePreview() {
    previewFocus.restore();
    setSelected(null);
  }
  return <section aria-label="Team memories search">
    <p className="hint">Find saved notes, decisions or glossary entries, including older versions. Nothing is recalled into chat.</p>
    <form className="history-search-form" onSubmit={e => { e.preventDefault(); search(); }}>
      <div className="field"><label htmlFor={field}>Search team memories</label>
        <input ref={inputRef} id={field} minLength={2} maxLength={160} value={q} onChange={e => reset(e.target.value)} /></div>
      <button type="submit" className="ghost" disabled={busy || q.trim().length < 2}>Find memories</button>
    </form>
    <p className={styles.limit}>Searches up to 64 memories per page, within the first 8,192 characters of each entry.</p>
    <p role="status" className="hint">{busy ? "Reading saved memories…" : notice ||
      (page && `${page.matches.length} matches in ${page.scanned} memories on this page.`)}</p>
    {page && !page.matches.length && <p className={styles.empty}>{page.next
      ? "No matches on this page. Search older memories to continue."
      : "No matches on this page. Try a different word from the saved text."}</p>}
    {page && <><ul className="history-search-results" aria-busy={busy}>{page.matches.map(hit => <li key={hit.id}>
      <button type="button" className="ghost history-result" aria-expanded={selected?.id === hit.id}
        aria-controls={selected?.id === hit.id ? previewId : undefined} onClick={e => { previewFocus.remember(e.currentTarget); open(hit); }}>
        <strong>{hit.teamName} · {hit.kind}</strong>
        <time dateTime={hit.createdAt}>{new Date(hit.createdAt).toLocaleString()}</time>
        <span>{states[hit.state]}: {hit.snippet}</span>
      </button></li>)}</ul>
      {page.next && <button type="button" className="ghost" disabled={busy} onClick={() => search(page.next!)}>Search older team memories</button>}
      <button type="button" className="ghost" disabled={busy} onClick={() => search()}>Search latest team memories</button>
    </>}
    {selected && <section id={previewId} className="history-record" onKeyDown={e => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closePreview(); }
    }} aria-label="Saved team memory">
      <h3 ref={headingRef} tabIndex={-1}>{selected.teamName}: {selected.kind}</h3>
      <p className="hint">{states[selected.state]} · <time dateTime={selected.createdAt}>{new Date(selected.createdAt).toLocaleString()}</time></p>
      <p className="entry-text">{selected.text || "No saved text."}</p>
      {selected.truncated && <p className="hint">Only the first 8,192 characters are shown.</p>}
      <button type="button" className="ghost" onClick={closePreview}>Close memory</button>
    </section>}
  </section>;
}
