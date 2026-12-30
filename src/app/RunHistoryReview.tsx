"use client";

import { useEffect, useRef, useState } from "react";
import { expectedWorkspaceHeaders } from "@/lib/workspace-context";
import { isRecordedRun, isRunReview, recordedTotal } from "@/lib/run-history-presentation";
import type { Outcome, RecordedRun, ReviewWindow, RunReview } from "@/lib/run-history-review";
import styles from "./RunHistoryReview.module.css";

const label: Record<Outcome, string> = {
  completed: "Completed", failed: "Failed", cancelled: "Cancelled", timed_out: "Timed out", unclassified: "Unclassified",
};
const unavailable = "Run history is unavailable. Try again.";
const workspaceChanged = "Workspace changed. Refresh before reviewing runs.";
const compactUtc = new Intl.DateTimeFormat("en", {
  month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC",
});
const dateUtc = new Intl.DateTimeFormat("en", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
function preciseUtc(value: string) {
  // Date rounds down to milliseconds. Preserve the server's six fractional digits.
  return `${dateUtc.format(new Date(value))} · ${value.slice(11, -1)}`;
}
type Source = { runId: string; record: RecordedRun | null };
type Pending = { kind: "review" } | { kind: "source"; runId: string };

export function RunHistoryReview({ workspace }: { workspace: string }) {
  const [period, setPeriod] = useState<ReviewWindow>("24h");
  const [review, setReview] = useState<RunReview | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  function reset() {
    request.current?.abort(); request.current = null;
    setReview(null); setSource(null); setError(""); setPending(null);
  }
  async function inspect(runId?: string) {
    if (pending) return;
    request.current?.abort();
    const current = new AbortController();
    request.current = current;
    if (!runId) setReview(null);
    setSource(null); setError(""); setPending(runId ? { kind: "source", runId } : { kind: "review" });
    let failure = unavailable;
    try {
      const response = await fetch("/api/history/runs", { method: "POST", cache: "no-store", credentials: "same-origin",
        headers: expectedWorkspaceHeaders(workspace), body: new URLSearchParams(runId ? { window: period, runId } : { window: period }),
        signal: current.signal });
      if (!response.ok) {
        failure = response.status === 401 || response.status === 403 || response.status === 409
          ? "Workspace access changed. Refresh before reviewing runs." : response.status === 504
            ? "The run history query timed out. Try a shorter period or try again later." : unavailable;
        throw Error();
      }
      const data = await response.json();
      if (request.current !== current || current.signal.aborted) return;
      if (!data || data.workspaceId !== workspace) { failure = workspaceChanged; throw Error(); }
      if (runId) {
        if (data.source !== null && (!isRecordedRun(data.source) || data.source.id !== runId)) throw Error();
        setSource({ runId, record: data.source });
      } else {
        if (!isRunReview(data.review, period)) throw Error();
        setReview(data.review);
      }
    } catch {
      if (request.current !== current || current.signal.aborted) return;
      setReview(null); setSource(null); setError(failure);
    } finally {
      if (request.current === current && !current.signal.aborted) setPending(null);
    }
  }

  const total = review ? recordedTotal(review) : null;
  const status = pending?.kind === "review" ? "Reading recorded runs…" : pending ? "Reading current source…"
    : error || (source ? source.record ? "Current source loaded." : "This source is no longer available in this period."
      : total === null ? "" : total + (total === "1" ? " recorded outcome." : " recorded outcomes."));
  return <section aria-label="Catch up on recorded runs" className={styles.panel}>
    <header>
      <h2 className="pane-h2">Catch up on runs</h2>
      <p className={styles.intro}>See how runs ended in this workspace. A completed status is not independent verification.</p>
    </header>
    <div className={styles.toolbar}>
      <label>Review period <select value={period} onChange={e => { reset(); setPeriod(e.target.value === "7d" ? "7d" : "24h"); }}>
        <option value="24h">Last 24 hours</option><option value="7d">Last 7 days</option></select></label>
      <button type="button" className="ghost" aria-disabled={!!pending} onClick={() => void inspect()}>Review runs</button>
    </div>
    <p role="status" aria-live="polite" aria-atomic="true" className={error ? styles.error : styles.status}>{status}</p>
    {review && <>
      <div className={styles.bounds} aria-label="Inclusive review window in UTC">
        <div><span>From · UTC</span><time dateTime={review.from}>{preciseUtc(review.from)}</time></div>
        <div><span>Through · UTC</span><time dateTime={review.through}>{preciseUtc(review.through)}</time></div>
      </div>
      {total === "0" ? <p className={styles.empty}>No dated run outcomes in this period. {period === "24h" ? "Try the last 7 days, or check again after a run ends." : "Check again after a run ends."}</p>
        : <p className={styles.legend}>Open an outcome to inspect up to five recent runs.</p>}
      <ul className={styles.groups}>{review.groups.map(group => <li key={group.outcome}>
        {group.recent.length ? <details>
          <summary><strong>{label[group.outcome]}: {group.total}</strong><span>{group.recent.length} shown</span></summary>
          <ul className={styles.records}>{group.recent.map(run => <li key={run.id}>
            <button type="button" className={styles.inspect} aria-disabled={!!pending} onClick={() => void inspect(run.id)}
              aria-label={`Inspect ${label[group.outcome].toLowerCase()} run ${run.id} at ${run.completedAt}`}>
              <code>{run.id.slice(0, 8)}…{run.id.slice(-4)}</code>
              <time dateTime={run.completedAt}>{compactUtc.format(new Date(run.completedAt))} UTC</time>
              <span>{pending?.kind === "source" && pending.runId === run.id ? "Reading…" : "Inspect"}</span>
            </button>
            {source?.runId === run.id && (source.record ? <dl className={styles.source} aria-label="Current source">
              <div><dt>Run ID</dt><dd><code>{source.record.id}</code></dd></div>
              <div><dt>Current outcome</dt><dd>{label[source.record.outcome]}</dd></div>
              <div><dt>Ended · UTC</dt><dd><time dateTime={source.record.completedAt}>{source.record.completedAt}</time></dd></div>
            </dl> : <p className={styles.missing}>This source is no longer available. Review again for a fresh snapshot.</p>)}
          </li>)}</ul>
        </details> : <div className={styles.zero}>{label[group.outcome]}: 0</div>}
      </li>)}</ul>
      <div className={styles.notes}>
        <p>Known terminal records without an end time: {review.undated} across all dates. These are not counted above.</p>
        <p>Bounds are inclusive. Samples are excluded. Unclassified means the recorded end time has no named outcome. Queue events, approvals and current attention are not included.</p>
      </div>
    </>}
  </section>;
}
