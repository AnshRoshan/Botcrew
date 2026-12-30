"use client";

import { useEffect, useId, useRef, useState } from "react";
import { isRunSearchStatus, RUN_SEARCH_PAGE_SIZE, RUN_SEARCH_TITLE_SIZE, type RunSearchRecord } from "@/lib/run-search-record";
import { useSearchPreviewFocus } from "./useSearchPreviewFocus";
import styles from "./RecordSearch.module.css";
import { expectedWorkspaceHeaders } from "@/lib/workspace-context";

type Page = { matches: RunSearchRecord[]; next: string | null; scanned: number };
const failure = "Saved runs could not be read. Refresh or try again.";
const obj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object";
const uuid = (v: unknown): v is string => typeof v === "string" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(v);

function recordOf(v: unknown): RunSearchRecord {
  if (!obj(v) || !uuid(v.id) || !uuid(v.agentId) || typeof v.title !== "string" ||
      [...v.title].length > RUN_SEARCH_TITLE_SIZE || !isRunSearchStatus(v.status) ||
      typeof v.startedAt !== "string" || !Number.isFinite(Date.parse(v.startedAt)) ||
      typeof v.truncated !== "boolean") throw Error(failure);
  return { id: v.id, agentId: v.agentId, title: v.title, status: v.status, startedAt: v.startedAt, truncated: v.truncated };
}

function pageOf(v: Record<string, unknown>): Page {
  if (!Array.isArray(v.matches) || typeof v.scanned !== "number" || !Number.isSafeInteger(v.scanned) ||
      v.scanned < 0 || v.scanned > RUN_SEARCH_PAGE_SIZE || v.matches.length > v.scanned ||
      (v.next !== null && !uuid(v.next))) throw Error(failure);
  return { matches: v.matches.map(recordOf), scanned: v.scanned, next: v.next };
}

export function RunSearch({ workspaceId, currentSeatNames }: { workspaceId: string; currentSeatNames: ReadonlyMap<string, string> }) {
  const field = useId(), previewId = useId();
  const active = useRef<AbortController | null>(null);
  const [q, setQ] = useState(""), [busy, setBusy] = useState(false), [notice, setNotice] = useState("");
  const [page, setPage] = useState<Page | null>(null), [selected, setSelected] = useState<RunSearchRecord | null>(null);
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
        body: new URLSearchParams({ scope: "runs", ...fields }), signal: current.signal, cache: "no-store" });
      if (!r.ok) throw Error(failure);
      const data: unknown = await r.json();
      if (current.signal.aborted || active.current !== current) return;
      if (!obj(data) || data.workspaceId !== workspaceId || data.scope !== "runs") throw Error(failure);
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
  function open(hit: RunSearchRecord) {
    setSelected(null);
    void read({ agentId: hit.agentId, recordId: hit.id }, data => {
      if (data.record === null) {
        previewFocus.unavailable(); setPage(null); setNotice("This saved run is no longer available."); return;
      }
      const record = recordOf(data.record);
      if (record.id !== hit.id || record.agentId !== hit.agentId) throw Error(failure);
      setSelected(record);
    });
  }
  function closePreview() {
    previewFocus.restore();
    setSelected(null);
  }
  // Do not save display names with hits or previews. A board refresh may
  // rename a seat or remove its name from the visible roster.
  function seatLabel(agentId: string) {
    const name = currentSeatNames.get(agentId);
    return name?.trim() ? `Current seat: ${name}` : "Current seat name unavailable in the loaded workspace";
  }
  return <section aria-label="Saved runs search">
    <p className="hint">Find a run by its saved title or status. Seat names reflect the loaded workspace, not necessarily their names when a run started. This only reads records, which may include samples; status alone does not verify success.</p>
    <form className="history-search-form" onSubmit={e => { e.preventDefault(); search(); }}>
      <div className="field"><label htmlFor={field}>Search run titles or status</label>
        <input ref={inputRef} id={field} minLength={2} maxLength={160} value={q} onChange={e => reset(e.target.value)} /></div>
      <button type="submit" className="ghost" disabled={busy || q.trim().length < 2}>Find runs</button>
    </form>
    <p className={styles.limit}>Searches up to 64 runs per page, within the first 512 characters of each title.</p>
    <p role="status" className="hint">{busy ? "Reading saved runs…" : notice ||
      (page && `${page.matches.length} matches in ${page.scanned} runs on this page.`)}</p>
    {page && !page.matches.length && <p className={styles.empty}>{page.next
      ? "No matches on this page. Search older runs to continue."
      : "No matches on this page. Try a different title or recorded status."}</p>}
    {page && <><ul className="history-search-results" aria-busy={busy}>{page.matches.map(hit => <li key={hit.id}>
      <button type="button" className="ghost history-result" aria-expanded={selected?.id === hit.id}
        aria-controls={selected?.id === hit.id ? previewId : undefined} onClick={e => { previewFocus.remember(e.currentTarget); open(hit); }}>
        <strong>{hit.title || "Untitled run"}{hit.truncated ? "…" : ""}</strong>
        <span>{seatLabel(hit.agentId)}</span>
        <time dateTime={hit.startedAt}>{new Date(hit.startedAt).toLocaleString()}</time>
        <span>Recorded status: {hit.status}</span>
      </button></li>)}</ul>
      {page.next && <button type="button" className="ghost" disabled={busy} onClick={() => search(page.next!)}>Search older runs</button>}
      <button type="button" className="ghost" disabled={busy} onClick={() => search()}>Search latest runs</button>
    </>}
    {selected && <section id={previewId} className="history-record" onKeyDown={e => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closePreview(); }
    }} aria-label="Saved run metadata">
      <h3 ref={headingRef} tabIndex={-1}>{selected.title || "Untitled run"}</h3>
      <p className="hint">{seatLabel(selected.agentId)}</p>
      <p className="hint">Recorded status: {selected.status} · Started <time dateTime={selected.startedAt}>{new Date(selected.startedAt).toLocaleString()}</time></p>
      {selected.truncated && <p className="hint">Only the first 512 title characters are shown.</p>}
      <button type="button" className="ghost" onClick={closePreview}>Close run</button>
    </section>}
  </section>;
}
