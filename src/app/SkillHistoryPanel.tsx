"use client";
import { useEffect, useRef, useState } from "react";
import type { RevisionInfo, RevisionText } from "@/lib/skill-history";

type Props = { skill: string; workspace: string };
export function SkillHistoryPanel({ skill, workspace }: Props) {
  const [open, setOpen] = useState(false);
  const [revisions, setRevisions] = useState<RevisionInfo[]>([]);
  const [before, setBefore] = useState<number | null>(null);
  const [left, setLeft] = useState<number | null>(null), [right, setRight] = useState<number | null>(null);
  const [pair, setPair] = useState<RevisionText[] | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const inflight = useRef<AbortController | null>(null);
  useEffect(() => () => inflight.current?.abort(), []);
  function clear() {
    setRevisions([]); setBefore(null); setLeft(null); setRight(null); setPair(null);
  }
  function close() {
    inflight.current?.abort(); inflight.current = null; clear(); setOpen(false); setBusy(false); setError("");
  }
  async function load(query: Record<string, string>) {
    inflight.current?.abort();
    const controller = new AbortController(); inflight.current = controller;
    setOpen(true); setBusy(true); setError(""); setPair(null);
    try {
      const res = await fetch("/api/skills/history?" + new URLSearchParams({ workspace, skill, ...query }), {
        signal: controller.signal, cache: "no-store", credentials: "same-origin", referrerPolicy: "no-referrer",
      });
      if (!res.ok) throw new Error(res.status === 422 ? "A revision is too large to compare here." :
        "History unavailable. Refresh this workspace and try again.");
      const result = await res.json();
      if (controller.signal.aborted) return;
      if (result.skillId !== skill) throw new Error("The selected skill changed.");
      if ("left" in query) {
        if (!Array.isArray(result.comparison) || result.comparison.length !== 2 ||
          result.comparison.some((r: RevisionText, i: number) => r?.version !== Number(i ? query.right : query.left) || typeof r.instructions !== "string")) {
          throw new Error("The selected revisions changed.");
        }
        setPair(result.comparison);
      } else {
        if (!Array.isArray(result.revisions)) throw new Error("Revision history unavailable.");
        setRevisions(result.revisions); setBefore(result.nextBefore);
      }
    } catch (e) {
      if (controller.signal.aborted) return;
      clear(); setError(e instanceof Error ? e.message : "Revision history unavailable.");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  if (!open) return <button type="button" onClick={() => load({})}>View revision history</button>;
  return <section aria-label="Skill revision history" className="skill-history">
    <strong>Revision history</strong> <button type="button" onClick={close}>Close history</button>
    <p>Choose two stored versions to compare instructions, declared tool labels and reference document metadata. This does not change the skill.</p>
    <ul>{revisions.map(r => <li key={r.version}>v{r.version} · <time dateTime={r.createdAt}>{r.createdAt.slice(0, 10)}</time>{" "}
      <button type="button" disabled={busy} aria-pressed={left === r.version} onClick={() => { setPair(null); setLeft(r.version); }}>Use v{r.version} on left</button>{" "}
      <button type="button" disabled={busy} aria-pressed={right === r.version} onClick={() => { setPair(null); setRight(r.version); }}>Use v{r.version} on right</button>
    </li>)}</ul>
    {!busy && !error && !revisions.length && <p>No stored revisions.</p>}
    {before !== null && <button type="button" disabled={busy} onClick={() => load({ before: String(before) })}>Older revisions</button>}{" "}
    <button type="button" disabled={busy} onClick={() => load({})}>Newest revisions</button>
    <p>Left: {left ? "v" + left : "not selected"} · Right: {right ? "v" + right : "not selected"}</p>
    <button type="button" disabled={busy || !left || !right || left === right} onClick={() => load({ left: String(left), right: String(right) })}>Compare revisions</button>
    {busy && <span role="status"> Loading…</span>}{error && <p role="alert">{error}</p>}
    {pair && <div className="skill-history-pair">{pair.map(r => <div key={r.version}>
      <strong>Instructions · v{r.version}</strong><pre>{r.instructions}</pre>
      <strong>Declared tool labels</strong>
      {r.declaredGrants ? <>
        <p>{r.declaredGrants.labels.join(", ") || "None of the recognized labels."}</p>
        {r.declaredGrants.omitted > 0 && <p>{r.declaredGrants.omitted} unrecognized {r.declaredGrants.omitted === 1 ? "entry" : "entries"} omitted.</p>}
      </> : <p>Declared labels unavailable.</p>}
      <p>These are stored declarations, not effective access or enabled tools.</p>
      <strong>Reference documents</strong>
      {r.referenceDocuments ? (r.referenceDocuments.length ?
        <ul>{r.referenceDocuments.map(f => <li key={f.name}>{f.name} · {f.bytes} bytes</li>)}</ul> :
        <p>No reference documents.</p>) : <p>Reference metadata unavailable.</p>}
      <p>Names and sizes only; matching metadata does not establish matching contents.</p>
    </div>)}</div>}
  </section>;
}
