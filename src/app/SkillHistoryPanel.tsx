"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { RevisionInfo, RevisionText } from "@/lib/skill-history";
import { revisionDifferences } from "@/lib/skill-history-review";
import { AccessibleDialog } from "./AccessibleDialog";
import styles from "./SkillHistoryPanel.module.css";

type Props = { skill: string; workspace: string; name: string };
type Pair = [RevisionText, RevisionText];

function Snapshot({ snapshot: r, side }: { snapshot: RevisionText; side: string }) {
  return <article className={styles.snapshot} aria-label={side + " version " + r.version}>
    <header><span>{side}</span><h4>Version {r.version}</h4></header>
    <h5>Instructions</h5>
    {r.instructions ? <pre tabIndex={0} aria-label={"Instructions for v" + r.version}>{r.instructions}</pre> : <p>No instruction text stored.</p>}
    <h5>Declared tool labels</h5>
    {r.declaredGrants ? <>
      {r.declaredGrants.labels.length ? <ul className={styles.labels}>{r.declaredGrants.labels.map(label => <li key={label}>{label}</li>)}</ul> :
        <p>None of the recognized labels.</p>}
      {r.declaredGrants.omitted > 0 && <p>{r.declaredGrants.omitted} unrecognized {r.declaredGrants.omitted === 1 ? "entry" : "entries"} omitted.</p>}
    </> : <p>Declared labels unavailable.</p>}
    <h5>Reference documents</h5>
    {r.referenceDocuments ? (r.referenceDocuments.length ?
      <ul>{r.referenceDocuments.map(f => <li key={f.name}>{f.name} · {f.bytes} bytes</li>)}</ul> :
      <p>No reference documents.</p>) : <p>Reference metadata unavailable.</p>}
  </article>;
}

function Comparison({ pair }: { pair: Pair }) {
  const [a, b] = pair;
  const diff = revisionDifferences(a, b);
  return <section className={styles.result} aria-label="Comparison result">
    <h3>Comparison summary</h3>
    <dl className={styles.summary}>
      <div><dt>Instructions</dt><dd>{diff.firstLine === null ? "Exact match" : "First difference at line " + diff.firstLine}</dd></div>
      <div><dt>Declared tools</dt><dd>{diff.labels}</dd></div>
      <div><dt>References</dt><dd>{diff.references}</dd></div>
    </dl>
    <p className={styles.note}>Tool labels are stored declarations, not effective access. Only reference names and sizes are compared, not document contents.</p>
    <div className={styles.pair}><Snapshot side="Baseline" snapshot={a} /><Snapshot side="Compare with" snapshot={b} /></div>
  </section>;
}

/** The caller keys this panel to workspace, identity, skill, version and status. No history is read on mount. */
export function SkillHistoryPanel({ skill, workspace, name }: Props) {
  const id = useId();
  const [host, setHost] = useState<Element | null>(null);
  const [revisions, setRevisions] = useState<RevisionInfo[]>([]);
  const [before, setBefore] = useState<number | null>(null), [olderPage, setOlderPage] = useState(false);
  const [left, setLeft] = useState<number | null>(null), [right, setRight] = useState<number | null>(null);
  const [pair, setPair] = useState<Pair | null>(null);
  const [busy, setBusy] = useState<"page" | "compare" | null>(null), [error, setError] = useState("");
  const inflight = useRef<AbortController | null>(null);
  useEffect(() => () => inflight.current?.abort(), []);
  function clear() {
    setRevisions([]); setBefore(null); setOlderPage(false); setLeft(null); setRight(null); setPair(null);
  }
  function close() {
    inflight.current?.abort(); inflight.current = null; clear(); setHost(null); setBusy(null); setError("");
  }
  async function load(query: Record<string, string>, suggestPair = false) {
    inflight.current?.abort();
    const controller = new AbortController(); inflight.current = controller;
    const compare = "left" in query;
    setBusy(compare ? "compare" : "page"); setError(""); setPair(null);
    try {
      const res = await fetch("/api/skills/history?" + new URLSearchParams({ workspace, skill, ...query }), {
        signal: controller.signal, cache: "no-store", credentials: "same-origin", referrerPolicy: "no-referrer",
      });
      if (controller.signal.aborted) return;
      if (compare && res.status === 422) {
        // Only keep known version numbers for the documented size refusal; no old snapshots survive.
        setError("A revision is too large to compare here. Choose a different pair."); return;
      }
      if (!res.ok) throw new Error();
      const result = await res.json();
      if (controller.signal.aborted) return;
      if (result.skillId !== skill) throw new Error();
      if (compare) {
        if (!Array.isArray(result.comparison) || result.comparison.length !== 2 ||
          result.comparison.some((r: RevisionText, i: number) => r?.version !== Number(i ? query.right : query.left) || typeof r.instructions !== "string")) {
          throw new Error();
        }
        setPair(result.comparison as Pair);
      } else {
        if (!Array.isArray(result.revisions)) throw new Error();
        setRevisions(result.revisions); setBefore(result.nextBefore); setOlderPage("before" in query);
        if (suggestPair && result.revisions.length >= 2) {
          setLeft(result.revisions[1].version); setRight(result.revisions[0].version);
        }
      }
    } catch {
      if (controller.signal.aborted) return;
      clear(); setError("History unavailable. Refresh the history or reopen this workspace.");
    } finally {
      if (!controller.signal.aborted) setBusy(null);
    }
  }

  const options = [...new Set([...revisions.map(r => r.version), ...[left, right].filter((v): v is number => v !== null)])].sort((a,b) => b-a);
  function choose(side: "left" | "right", value: string) {
    setPair(null); setError(""); (side === "left" ? setLeft : setRight)(value ? Number(value) : null);
  }
  return <><button type="button" className="ghost" aria-haspopup="dialog" onClick={e => {
    setHost(e.currentTarget.closest(".workbench") ?? document.body); void load({}, true);
  }}>View revision history</button>
    {host && createPortal(<AccessibleDialog labelledBy={id + "-title"} describedBy={id + "-intro"} wide style={{width:"min(58rem, 100%)"}} onDismiss={close}>
      <section aria-label="Skill revision history" className={styles.panel}>
        <header className={styles.top}>
          <div><p className={styles.eyebrow}>Skills / Revision history</p><h2 id={id + "-title"}>{name}</h2></div>
          <button type="button" className="ghost" data-dialog-initial-focus onClick={close}>Close history</button>
        </header>
        <p id={id + "-intro"} className={styles.lede}>Compare two saved versions. This read-only view does not edit, activate or roll back the skill.</p>
        {revisions.length > 0 && <>
          <div className={styles.selection}>
            {(["left", "right"] as const).map(side => <label key={side}>
              {side === "left" ? "Baseline version" : "Compare with version"}
              <select value={(side === "left" ? left : right) ?? ""} disabled={!!busy} onChange={e => choose(side, e.target.value)}>
                <option value="">Choose a version</option>
                {options.map(v => {
                  const row = revisions.find(r => r.version === v);
                  return <option key={v} value={v}>v{v}{row ? " · " + row.createdAt.slice(0, 10) : " · selected on another page"}</option>;
                })}
              </select>
            </label>)}
          </div>
          <div className={styles.pages}>
            <span>{revisions.length === 1 ? "Showing v" + revisions[0].version : "Showing v" + revisions[0].version + " to v" + revisions[revisions.length-1].version}</span>
            {before !== null && <button type="button" className="ghost" disabled={!!busy} onClick={() => load({ before: String(before) })}>Older revisions</button>}
            {olderPage && <button type="button" className="ghost" disabled={!!busy} onClick={() => load({})}>Newest revisions</button>}
          </div>
          {left !== null && left === right && <p className={styles.note}>Choose two different versions to compare.</p>}
          {options.length === 1 && before === null && !olderPage && <p className={styles.note}>A comparison needs two stored versions. This skill has one.</p>}
          <button type="button" className="primary" disabled={!!busy || !left || !right || left === right} onClick={() => load({ left: String(left), right: String(right) })}>Compare revisions</button>
        </>}
        <p role="status" className={styles.status}>{busy ? (busy === "page" ? "Loading stored versions…" : "Reading the selected snapshots…") :
          pair ? "Showing v" + pair[0].version + " compared with v" + pair[1].version + "." : !error && !revisions.length ? "No stored revisions." : ""}</p>
        {error && <div className={styles.notice}><p role="alert">{error}</p>{!revisions.length && <button type="button" className="ghost" onClick={() => load({}, true)}>Refresh history</button>}</div>}
        {pair && <Comparison pair={pair} />}
      </section>
    </AccessibleDialog>, host)}
  </>;
}
