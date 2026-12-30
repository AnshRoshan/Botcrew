"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useSearchPreviewFocus } from "./useSearchPreviewFocus";
import { expectedWorkspaceHeaders } from "@/lib/workspace-context";

type Hit = { id: string; kind: "seat" | "team"; subjectId: string; subjectName: string;
  role: "user" | "assistant"; createdAt: string; snippet: string };
type Page = { matches: Hit[]; next: string | null; scanned: number };
type Selection = { hit: Hit; text: string; nextOffset: number | null };
const errorText = "Workspace history could not be read. Refresh or try again.";
const obj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object";
const uuid = (v: unknown): v is string => typeof v === "string" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(v);
function pageOf(v: Record<string, unknown>): Page {
  if (v.scope !== "workspace" || !Array.isArray(v.matches) || typeof v.scanned !== "number" ||
      !Number.isSafeInteger(v.scanned) || v.scanned < 0 || v.scanned > 64 || v.matches.length > v.scanned ||
      (v.next !== null && !uuid(v.next))) throw Error(errorText);
  const matches = v.matches.map((x: unknown): Hit => {
    if (!obj(x) || !uuid(x.id) || !uuid(x.subjectId) || (x.kind !== "seat" && x.kind !== "team") ||
        (x.role !== "user" && x.role !== "assistant") || typeof x.subjectName !== "string" ||
        typeof x.snippet !== "string" || typeof x.createdAt !== "string" ||
        !Number.isFinite(Date.parse(x.createdAt))) throw Error(errorText);
    return { id: x.id, kind: x.kind, subjectId: x.subjectId, subjectName: x.subjectName,
      role: x.role, snippet: x.snippet, createdAt: x.createdAt };
  });
  return { matches, scanned: v.scanned, next: v.next };
}
export function WorkspaceHistorySearch({ workspaceId }: { workspaceId: string }) {
  const field = useId(), previewId = useId();
  const active = useRef<AbortController | null>(null);
  const [q, setQ] = useState(""), [busy, setBusy] = useState(false), [notice, setNotice] = useState("");
  const [page, setPage] = useState<Page | null>(null), [selected, setSelected] = useState<Selection | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const previewFocus = useSearchPreviewFocus(selected ?? undefined, inputRef, headingRef);
  useEffect(() => () => active.current?.abort(), []);
  function reset(value: string) {
    active.current?.abort(); active.current = null;
    setBusy(false); setQ(value); setNotice(""); setPage(null); setSelected(null);
  }
  async function read(fields: Record<string, string>, consume: (data: Record<string, unknown>) => void) {
    active.current?.abort();
    const current = new AbortController(); active.current = current;
    setBusy(true); setNotice("");
    try {
      const r = await fetch("/api/history/search", { method: "POST", headers: expectedWorkspaceHeaders(workspaceId),
        body: new URLSearchParams(fields), signal: current.signal, cache: "no-store" });
      if (!r.ok) throw Error(errorText);
      const data: unknown = await r.json();
      if (current.signal.aborted || active.current !== current) return;
      if (!obj(data) || data.workspaceId !== workspaceId) throw Error(errorText);
      consume(data);
    } catch {
      if (active.current === current && !current.signal.aborted) {
        previewFocus.unavailable(); setPage(null); setSelected(null); setNotice(errorText);
      }
    } finally {
      if (active.current === current && !current.signal.aborted) { active.current = null; setBusy(false); }
    }
  }
  function search(beforeId?: string) {
    setSelected(null); setPage(null);
    void read({ scope: "workspace", q: q.trim(), ...(beforeId ? { beforeId } : {}) }, data => setPage(pageOf(data)));
  }
  function open(hit: Hit, offset = 0) {
    setSelected(null);
    void read({ kind: hit.kind, subjectId: hit.subjectId, recordId: hit.id, offset: String(offset) }, data => {
      const r = data.record;
      if (r === null) { previewFocus.unavailable(); setPage(null); setNotice("The saved record is no longer available."); return; }
      if (!obj(r) || r.id !== hit.id || typeof r.text !== "string" || (r.nextOffset !== null &&
          !(typeof r.nextOffset === "number" && Number.isSafeInteger(r.nextOffset) && r.nextOffset > offset))) throw Error(errorText);
      setSelected({ hit, text: r.text, nextOffset: r.nextOffset });
    });
  }
  function close() {
    active.current?.abort(); active.current = null;
    previewFocus.restore();
    setSelected(null); setBusy(false); setNotice("");
  }
  return <section aria-label="All conversations search">
    <p className="hint">Find words in saved seat and team messages in this workspace. Each page searches up to 64 messages, newest first.</p>
    <form className="history-search-form" onSubmit={e => { e.preventDefault(); if (q.trim().length >= 2) search(); }}>
      <div className="field"><label htmlFor={field}>Search workspace messages</label>
        <input ref={inputRef} id={field} minLength={2} maxLength={160} value={q} onChange={e => reset(e.target.value)} /></div>
      <button className="ghost" disabled={busy || q.trim().length < 2}>Find messages</button>
    </form>
    <p ref={statusRef} tabIndex={-1} role="status" className="hint">{busy ? "Reading saved messages…" : notice ||
      (page && `${page.matches.length} matches in ${page.scanned} messages on this page.`)}</p>
    {page && <><ul className="history-search-results" aria-busy={busy}>{page.matches.map(hit => <li key={hit.id}>
      <button type="button" className="ghost history-result" aria-disabled={busy}
        aria-expanded={selected?.hit.id === hit.id} aria-controls={selected?.hit.id === hit.id ? previewId : undefined}
        onClick={e => {
          if (busy) return;
          previewFocus.remember(e.currentTarget);
          open(hit);
        }}>
        <strong>{hit.kind === "team" ? "Team" : "Seat"}: {hit.subjectName}</strong>
        <time dateTime={hit.createdAt}>{new Date(hit.createdAt).toLocaleString()}</time>
        <span>{hit.role === "user" ? "User" : "Assistant"}: {hit.snippet}</span>
      </button></li>)}</ul>
      {page.next && <button type="button" className="ghost" disabled={busy} onClick={() => search(page.next!)}>Search older workspace messages</button>}
    </>}
    {selected && <section id={previewId} className="history-record" aria-label="Workspace search result" onKeyDown={e => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
    }}>
      <h3 ref={headingRef} tabIndex={-1}>{selected.hit.subjectName}: saved message</h3>
      <p className="entry-text">{selected.text || "No visible text in this portion."}</p>
      {selected.nextOffset !== null && <button type="button" className="ghost" disabled={busy}
        onClick={e => {
          previewFocus.waitAt(e.currentTarget, statusRef.current);
          open(selected.hit, selected.nextOffset!);
        }}>Read next portion</button>}
      <button type="button" className="ghost" onClick={close}>Close message</button></section>}
  </section>;
}
