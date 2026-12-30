"use client";

import { useId, useState } from "react";
import { createPortal } from "react-dom";
import { AccessibleDialog } from "./AccessibleDialog";
import styles from "./SkillHistoryPanel.module.css";

type Snapshot = Readonly<{
  name: string;
  description: string;
  scope: string;
  status: string;
  currentVersion: number;
  instructions: string;
  toolGrants: readonly string[];
}>;

export function SkillInstructionsRecord({ skill }: { skill: Snapshot }) {
  return <article className={styles.snapshot} aria-label={"Current stored version " + skill.currentVersion}>
    <header><span>{skill.status === "active" ? "Active · stored version" : "Stored version"}</span><h3>Version {skill.currentVersion}</h3></header>
    {skill.description && <p>{skill.description}</p>}
    <h4 className={styles.note}>Instructions</h4>
    {skill.instructions ? <pre tabIndex={0} aria-label={"Instructions for v" + skill.currentVersion}>{skill.instructions}</pre> : <p>No instruction text stored.</p>}
    <h4 className={styles.note}>Declared scope</h4>
    <p>{skill.scope === "org" ? "Workspace" : skill.scope === "team" ? "Team" : skill.scope === "seat" ? "Seat" : "Scope unavailable"}</p>
    <h4 className={styles.note}>Declared tool labels</h4>
    {skill.toolGrants.length ? <ul className={styles.labels}>{skill.toolGrants.map((label, i) => <li key={i}>{label}</li>)}</ul> : <p>No declared tool labels.</p>}
    <p className={styles.note}>Stored labels do not establish effective access or which tools were used.</p>
  </article>;
}

/** Render the current board snapshot, not an editable copy or an effective capability check.
 * The caller remounts this disclosure on workspace, identity, skill, revision and status changes.
 */
export function SkillInstructionsPreview({ skill }: { skill: Snapshot }) {
  const id = useId();
  const [host, setHost] = useState<Element | null>(null);
  const close = () => setHost(null);
  return <>
    <button type="button" className="ghost" aria-haspopup="dialog" onClick={e => setHost(e.currentTarget.closest(".workbench") ?? document.body)}>View instructions</button>
    {host && createPortal(<AccessibleDialog labelledBy={id + "-title"} describedBy={id + "-intro"} onDismiss={close} wide>
      <section className={styles.panel}>
        <header className={styles.top}>
          <div>
            <p className={styles.eyebrow}>Skills / Current instructions</p>
            <h2 id={id + "-title"}>{skill.name}</h2>
          </div>
          <button type="button" className="ghost" data-dialog-initial-focus onClick={close}>Close instructions</button>
        </header>
        <p id={id + "-intro"} className={styles.lede}>Inspect the stored instructions from the current workspace view. This does not create a revision, activate anything or change the skill.</p>
        <SkillInstructionsRecord skill={skill} />
      </section>
    </AccessibleDialog>, host)}
  </>;
}
