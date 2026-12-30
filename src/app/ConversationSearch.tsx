"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { WorkspaceHistorySearch } from "./WorkspaceHistorySearch";
import { TeamMemorySearch } from "./TeamMemorySearch";
import { RunSearch } from "./RunSearch";
import { useSearchPreviewFocus } from "./useSearchPreviewFocus";
import styles from "./RecordSearch.module.css";
import { expectedWorkspaceHeaders } from "@/lib/workspace-context";

type Hit = { id: string; author: string; createdAt: string; snippet: string };
type Results = { matches: Hit[]; scanned: number; next: string | null };
type Formats = "markdown" | "markdown+json" | "too-large" | null;
type RecordChunk = { formats: Formats; id: string; author: string; createdAt: string; text: string; nextOffset: number | null };
const failure = "Saved history could not be read. Refresh or try again.";
const nullableString = (x: unknown): x is string | null => x === null || typeof x === "string";
const metadata = (x: unknown): x is { id: string; author: string; createdAt: string } => {
  if (!x || typeof x !== "object") return false;
  const row = x as Record<string, unknown>;
  return typeof row.id === "string" && typeof row.author === "string" && typeof row.createdAt === "string" && Number.isFinite(Date.parse(row.createdAt));
};
const asResults = (x: Record<string, unknown>): Results => {
  if (!Array.isArray(x.matches) || !x.matches.every(m => metadata(m) && "snippet" in m && typeof m.snippet === "string") ||
    typeof x.scanned !== "number" || !Number.isSafeInteger(x.scanned) || x.scanned < 0 || !nullableString(x.next)) throw new Error(failure);
  return { matches: x.matches as Hit[], scanned: x.scanned, next: x.next };
};
const asRecord = (value: unknown, expectedId: string, offset: number): RecordChunk | null => {
  if (value === null) return null;
  if (!metadata(value) || value.id !== expectedId || !("text" in value) || typeof value.text !== "string" || !("nextOffset" in value) ||
    !(value.nextOffset === null || (typeof value.nextOffset === "number" && Number.isSafeInteger(value.nextOffset) && value.nextOffset > offset))) throw new Error(failure);
  const formats = "formats" in value ? value.formats : null;
  if (formats !== null && formats !== "markdown" && formats !== "markdown+json" && formats !== "too-large") throw new Error(failure);
  return { ...value, text: value.text, nextOffset: value.nextOffset, formats };
};

function saveFile(blob: Blob, filename: "answer.md" | "answer.json" | "recent-conversation.txt") {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url; link.download = filename;
  document.body.append(link);
  try { link.click(); }
  finally { link.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
}

/** Parent keys this by workspace, account/role generation and selected conversation. A
 * reader never imports historical rows into the mutable board or composer window. */
type Conversation = { workspaceId: string; kind: "seat" | "team"; subjectId: string };
type Source = "current" | "workspace" | "memories" | "runs";

export function ConversationSearch({ currentSeatNames, ...props }: Conversation & { currentSeatNames: ReadonlyMap<string, string> }) {
  const sourceField = useId();
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState<Source>("current");
  return <details className={`conversation-search ${styles.reader}`} onToggle={e => {
    const expanded = e.currentTarget.open;
    setOpen(expanded);
    if (!expanded) setSource("current");
  }}>
    <summary className={styles.summary}>
      <span>Conversation history</span><span className={styles.scopeHint}>Messages, memories &amp; runs</span>
    </summary>
    {open && <div className={styles.body}>
      <div className={styles.source}>
        <label htmlFor={sourceField}>Search in</label>
        <select id={sourceField} value={source} onChange={e => {
          const value = e.currentTarget.value;
          if (value === "current" || value === "workspace" || value === "memories" || value === "runs") setSource(value);
        }}>
          <option value="current">This conversation</option>
          <option value="workspace">All conversations</option>
          <option value="memories">Team memories</option>
          <option value="runs">Saved runs</option>
        </select>
      </div>
      {/* Each reader owns its query, controller and results. Switching source or
          closing the disclosure unmounts it; never send a term to another scope. */}
      {source === "current" && <CurrentConversationSearch {...props} />}
      {source === "workspace" && <WorkspaceHistorySearch workspaceId={props.workspaceId} />}
      {source === "memories" && <TeamMemorySearch workspaceId={props.workspaceId} />}
      {source === "runs" && <RunSearch workspaceId={props.workspaceId} currentSeatNames={currentSeatNames} />}
    </div>}
  </details>;
}

function CurrentConversationSearch({ workspaceId, kind, subjectId }: Conversation) {
  const queryId = useId(), previewId = useId();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Results | null>(null);
  const [record, setRecord] = useState<RecordChunk | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  const previewFocus = useSearchPreviewFocus(record ?? undefined, inputRef, headingRef);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  function reset(value: string) {
    active.current?.abort(); active.current = null;
    setQuery(value); setResults(null); setRecord(null); setNotice(""); setBusy(false);
  }
  async function request(params: Record<string, string>, consume: (data: Record<string, unknown>) => void) {
    active.current?.abort();
    const controller = new AbortController(); active.current = controller;
    setBusy(true); setNotice("");
    try {
      const r = await fetch("/api/history/search", {
        method: "POST", headers: expectedWorkspaceHeaders(workspaceId), cache: "no-store",
        body: new URLSearchParams({ kind, subjectId, ...params }), signal: controller.signal,
      });
      if (!r.ok) throw new Error(failure);
      const data: unknown = await r.json();
      if (controller.signal.aborted || active.current !== controller) return;
      if (!data || typeof data !== "object" || !("workspaceId" in data) || data.workspaceId !== workspaceId) throw new Error(failure);
      consume(data as Record<string, unknown>);
    } catch {
      if (!controller.signal.aborted && active.current === controller) {
        // A refusal or stale workspace may mean previously returned content is no longer safe.
        previewFocus.unavailable(); setResults(null); setRecord(null); setNotice(failure);
      }
    } finally {
      if (!controller.signal.aborted && active.current === controller) { active.current = null; setBusy(false); }
    }
  }
  function scan(beforeId?: string) {
    const q = query.trim();
    if (q.length < 2 || q.length > 160) return;
    setRecord(null); setResults(null);
    void request({ q, ...(beforeId ? { beforeId } : {}) }, data => setResults(asResults(data)));
  }
  function openRecord(id: string, offset = 0) {
    setRecord(null);
    void request({ recordId: id, offset: String(offset) }, data => {
      const selected = asRecord(data.record, id, offset);
      setRecord(selected);
      if (!selected) { previewFocus.unavailable(); setNotice("This saved record is no longer available."); }
    });
  }
  function downloadHandoff() {
    void request({ view: "handoff" }, data => {
      if (data.kind !== kind || data.subjectId !== subjectId) throw new Error(failure);
      if (data.handoff === null) { setNotice("No saved messages to download in this conversation."); return; }
      if (typeof data.handoff !== "string" || !data.handoff.length || data.handoff.length > 90_000) throw new Error(failure);
      saveFile(new Blob([data.handoff], { type: "text/plain;charset=utf-8" }), "recent-conversation.txt");
      setNotice("Download requested.");
    });
  }
  function downloadAnswer(recordId: string, format: "markdown" | "json") {
    void request({ view: "artifact", recordId, format }, data => {
      if (data.kind !== kind || data.subjectId !== subjectId || data.recordId !== recordId || data.format !== format) throw new Error(failure);
      if (data.artifact === null) { setRecord(null); setNotice("This answer is no longer available in that format."); return; }
      if (typeof data.artifact !== "string" || !data.artifact.length) throw new Error(failure);
      // Do not render Markdown, follow its links, or interpret JSON. Download local text.
      const blob = new Blob([data.artifact], { type: format === "json" ? "application/json" : "text/plain;charset=utf-8" });
      if (blob.size > 64 * 1024) throw new Error(failure);
      saveFile(blob, format === "json" ? "answer.json" : "answer.md");
      setNotice("Download requested.");
    });
  }
  function closeRecord() {
    active.current?.abort(); active.current = null;
    previewFocus.restore();
    setRecord(null); setBusy(false); setNotice("");
  }
  function submit(e: FormEvent) { e.preventDefault(); scan(); }

  return <section aria-label="Current conversation search">
    <p className="hint">Search all saved history in this conversation, including records outside the loaded thread. Each search scans a bounded page of earlier messages.</p>
    <form className="history-search-form" onSubmit={submit}>
      <div className="field"><label htmlFor={queryId}>Search saved history</label><input ref={inputRef} id={queryId} maxLength={160} minLength={2} value={query} onChange={event => reset(event.target.value)} /></div>
      <button type="submit" className="ghost" disabled={busy || query.trim().length < 2}>Search</button>
    </form>
    <div>
      <button type="button" className="ghost" disabled={busy} onClick={downloadHandoff}>Download recent messages (.txt)</button>
      <p className="hint">Up to 20 messages, 2,000 characters each. No attachments or tool activity. Review the text before sharing.</p>
    </div>
    <div ref={statusRef} tabIndex={-1} role="status" aria-live="polite" className="hint">
      {busy ? "Reading saved history…" : notice || (results && `${results.scanned} saved records scanned. ${results.matches.length} matching records.`)}
    </div>
    {results && <>
      {!results.matches.length && <p>No matches in this page of saved records.</p>}
      <ul className="history-search-results" aria-busy={busy}>
        {results.matches.map(hit => <li key={hit.id}>
          <button className="ghost history-result" type="button" aria-disabled={busy}
            aria-expanded={record?.id === hit.id} aria-controls={record?.id === hit.id ? previewId : undefined}
            aria-label={`Open saved record by ${hit.author}: ${hit.snippet}`} onClick={e => {
              if (busy) return;
              previewFocus.remember(e.currentTarget);
              openRecord(hit.id);
            }}>
            <strong>{hit.author}</strong><time dateTime={hit.createdAt}>{new Date(hit.createdAt).toLocaleString()}</time><span>{hit.snippet}</span>
          </button>
        </li>)}
      </ul>
      {results.next && <button className="ghost" disabled={busy} type="button" onClick={() => scan(results.next!)}>Search earlier records</button>}
      <button className="ghost" disabled={busy} type="button" onClick={() => scan()}>Search from latest</button>
    </>}
    {record && <section id={previewId} className="history-record" aria-label="Selected saved record" onKeyDown={e => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeRecord(); }
    }}>
      <h3 ref={headingRef} tabIndex={-1}>Saved record</h3><strong>{record.author}</strong> <time dateTime={record.createdAt}>{new Date(record.createdAt).toLocaleString()}</time>
      <p className="entry-text">{record.text || "No visible text in this portion."}</p>
      {record.nextOffset !== null && <button className="ghost" type="button" disabled={busy} onClick={e => {
        previewFocus.waitAt(e.currentTarget, statusRef.current);
        openRecord(record.id, record.nextOffset!);
      }}>Read next portion</button>}
      {(record.formats === "markdown" || record.formats === "markdown+json") && <>
        <button className="ghost" type="button" disabled={busy} onClick={() => downloadAnswer(record.id, "markdown")}>Download answer (.md)</button>
        {record.formats === "markdown+json" && <button className="ghost" type="button" disabled={busy} onClick={() => downloadAnswer(record.id, "json")}>Download JSON (.json)</button>}
        <p className="hint">The file contains the complete visible answer, not just this portion. Review links and sensitive text before sharing.</p>
      </>}
      {record.formats === "too-large" && <p className="hint">This answer exceeds the 64 KiB download limit. No shortened file is offered.</p>}
      <button className="ghost" type="button" onClick={closeRecord}>Close saved record</button>
    </section>}
  </section>;
}
