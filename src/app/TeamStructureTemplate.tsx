"use client";

import { useState } from "react";
import { teamStructureTemplate, type TeamStructureSource, type SeatStructureSource } from "@/lib/team-structure";
import styles from "./TeamStructureTemplate.module.css";

export function TeamStructureTemplate({ team, members }: { team: TeamStructureSource; members: readonly SeatStructureSource[] }) {
  const candidate = teamStructureTemplate(team, members);
  const currentJson = candidate.ok ? candidate.json : null;
  const [review, setReview] = useState<{ json: string | null; changed: boolean; failed: boolean }>({ json: null, changed: false, failed: false });

  // Retire a review even if a later board refresh restores the earlier structure.
  // A different team/workspace/identity is keyed by the parent and unmounts the review.
  if (review.json !== null && review.json !== currentJson) setReview({ json: null, changed: true, failed: false });
  const reviewed = review.json !== null && review.json === currentJson;
  const download = () => {
    if (!candidate.ok || review.json !== candidate.json) return;
    let url: string | null = null;
    const link = document.createElement("a");
    try {
      url = URL.createObjectURL(new Blob([candidate.json], { type: "application/json" }));
      link.href = url;
      link.download = "botcrew-team-structure.json";
      document.body.append(link);
      link.click();
      setReview(current => ({ ...current, failed: false }));
    } catch {
      setReview(current => ({ ...current, failed: true }));
    } finally {
      link.remove();
      if (url !== null) { const objectUrl = url; window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000); }
    }
  };

  return <section className={styles.panel} aria-labelledby="team-structure-title">
    <h2 id="team-structure-title">Team structure template</h2>
    <p>Save the displayed team name, seat names and roles, reporting lines and explicitly selected lead as a local JSON document. Import is not implemented; this is not a workspace backup or an executable plan.</p>
    <p>Instructions, team briefs, source record identifiers, credentials, permissions, model settings, tools, skills, conversations and history are not included. Names and roles are free-form text; review them for sensitive information before downloading. No automatic secret redaction is performed.</p>
    {!candidate.ok && <p className={styles.notice} role="status">{candidate.reason}</p>}
    <button className="ghost" type="button" disabled={!candidate.ok} aria-expanded={reviewed}
      onClick={() => setReview({ json: reviewed ? null : currentJson, changed: false, failed: false })}>
      {reviewed ? "Close structure review" : "Review structural template"}
    </button>
    {review.changed && !reviewed && <p className={styles.notice} role="status">The displayed team structure changed. Review the current version before downloading.</p>}
    {reviewed && <div className={styles.review}>
      <label htmlFor="team-structure-json">Exact JSON to download</label>
      <textarea id="team-structure-json" className={styles.json} readOnly rows={9} value={review.json!} />
      <p>A null lead means no lead was explicitly selected in the source. No source identifiers are retained as graph references; the seat keys are local to this document.</p>
      <button className="primary" type="button" onClick={download}>Download reviewed template (.json)</button>
      {review.failed && <p role="status">The browser could not download this template. You can still review the text above.</p>}
    </div>}
  </section>;
}
