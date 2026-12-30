"use client";

import { useEffect, useRef, useState } from "react";
import { expectedWorkspaceHeaders } from "@/lib/workspace-context";
import type { Outcome, RecordedRun, ReviewWindow, RunReview } from "@/lib/run-history-review";

const label: Record<Outcome, string> = {
  completed: "Completed", failed: "Failed", cancelled: "Cancelled", timed_out: "Timed out", unclassified: "Unclassified",
};
const when = (value: string) => new Date(value).toLocaleString();

export function RunHistoryReview({ workspace }: { workspace: string }) {
  const [period, setPeriod] = useState<ReviewWindow>("24h");
  const [review, setReview] = useState<RunReview | null>(null);
  const [source, setSource] = useState<RecordedRun | "missing" | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  function reset() {
    request.current?.abort(); request.current = null;
    setReview(null); setSource(null); setError(""); setPending(false);
  }
  async function inspect(runId?: string) {
    request.current?.abort();
    const current = new AbortController();
    request.current = current;
    if (!runId) setReview(null);
    setSource(null); setError(""); setPending(true);
    try {
      const response = await fetch("/api/history/runs", { method: "POST", cache: "no-store", credentials: "same-origin",
        headers: expectedWorkspaceHeaders(workspace), body: new URLSearchParams(runId ? { window: period, runId } : { window: period }),
        signal: current.signal });
      if (!response.ok) throw Error(response.status === 401 || response.status === 403 || response.status === 409
        ? "Workspace access changed. Refresh before reviewing runs." : response.status === 504
          ? "The run history query timed out. Try a shorter period or try again later." : "Run history is unavailable. Try again.");
      const data = await response.json();
      if (request.current !== current || current.signal.aborted) return;
      if (data.workspaceId !== workspace) throw Error("Workspace changed. Refresh before reviewing runs.");
      if (runId) {
        if (data.source !== null && data.source?.id !== runId) throw Error("Run metadata is unavailable.");
        setSource(data.source ?? "missing");
      } else {
        if (data.review?.window !== period || !Array.isArray(data.review.groups)) throw Error("Run history is unavailable.");
        setReview(data.review);
      }
    } catch (e) {
      if (request.current !== current || current.signal.aborted) return;
      setReview(null); setSource(null); setError(e instanceof Error ? e.message : "Run history is unavailable.");
    } finally {
      if (request.current === current && !current.signal.aborted) setPending(false);
    }
  }
  return <section aria-label="Catch up on recorded runs">
    <h2 className="pane-h2">Catch up on runs</h2>
    <p className="hint">Review retained outcomes in this workspace. Completing a run is a recorded status, not proof that the task succeeded.</p>
    <label>Review period <select value={period} onChange={e => { reset(); setPeriod(e.target.value === "7d" ? "7d" : "24h"); }}>
      <option value="24h">Last 24 hours</option><option value="7d">Last 7 days</option></select></label>{" "}
    <button type="button" className="ghost" disabled={pending} onClick={() => void inspect()}>Review runs</button>
    <div role="status">{pending ? "Reading recorded runs…" : error || (source === "missing" ? "This source is no longer available in this period." : "")}</div>
    {source && source !== "missing" && <p>Current source: <code>{source.id}</code> · {label[source.outcome]} · <time dateTime={source.completedAt}>{source.completedAt}</time></p>}
    {review && <>
      <p className="hint">From <time dateTime={review.from}>{when(review.from)}</time> through <time dateTime={review.through}>{when(review.through)}</time>, inclusive. Sample runs are excluded. Known terminal records without an end time: {review.undated} across all dates (not counted below).</p>
      <ul>{review.groups.map(group => <li key={group.outcome}>
        <strong>{label[group.outcome]}: {group.total}</strong> <span className="hint">({group.recent.length} shown)</span>
        {group.recent.length > 0 && <ul>{group.recent.map(run => <li key={run.id}>
          <button type="button" className="ghost" disabled={pending} onClick={() => void inspect(run.id)}>
            Inspect {label[group.outcome].toLowerCase()} run {run.id.slice(0, 8)} · {when(run.completedAt)}
          </button></li>)}</ul>}
      </li>)}</ul>
      <p className="hint">Unclassified means an end time was recorded without one of the four named outcomes. Approvals, queue events and current attention are not included.</p>
    </>}
  </section>;
}
