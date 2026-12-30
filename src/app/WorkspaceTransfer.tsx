"use client";

import { useId, useRef, useState } from "react";
import { MAX_RESTORE_BYTES } from "@/lib/restore-availability";
import styles from "./WorkspaceTransfer.module.css";

type Props = {
  workspaceId: string;
  availability: { available: boolean; reason: string };
  disabled: boolean;
  notice: string;
  onRestore: (file: File) => Promise<void>;
};

/** A file stays in this mounted settings view until a separate explicit confirmation.
 * This is metadata review, not a client-side parser or a promise of a valid restore. */
export function WorkspaceTransfer({ workspaceId, availability, disabled, notice, onRestore }: Props) {
  const id = useId();
  const picker = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [feedback, setFeedback] = useState("");
  const locked = disabled || !availability.available;

  function choose(selected?: File) {
    if (!selected || locked) return;
    if (selected.size === 0 || selected.size > MAX_RESTORE_BYTES) {
      setFile(null);
      setFeedback(selected.size === 0 ? "This file is empty. Choose a full JSON export." : "This file exceeds the 32 MiB restore limit. Choose a smaller full export.");
      return;
    }
    setFile(selected);
    setFeedback("");
  }

  return <section className={styles.transfer} aria-labelledby={id + "-title"}>
    <h3 ref={heading} id={id + "-title"} tabIndex={-1}>Export and restore</h3>
    <div className={styles.step}>
      <h4>Download workspace records</h4>
      <p>Full JSON includes supported records and may contain private messages. Store it privately. It is not a database or attachment backup.</p>
      <a className="ghost" href={`/api/export?mode=full&workspace=${encodeURIComponent(workspaceId)}`} download>Export full JSON</a>
    </div>
    <div className={styles.step}>
      <h4>Restore a separate workspace</h4>
      <p id={id + "-availability"}>{availability.reason}</p>
      <p id={id + "-scope"}>Use a full JSON export up to 32 MiB, not an audit export. Botcrew exports omit seat instructions and attachment files. Channels, triggers, vault credentials and sessions are not restored.</p>
      <div className="field">
        <label htmlFor={id + "-file"}>Choose a full JSON export</label>
        <input ref={picker} id={id + "-file"} type="file" accept=".json,application/json"
          aria-describedby={id + "-availability " + id + "-scope " + id + "-local"}
          disabled={locked} onChange={e => { const selected = e.currentTarget.files?.[0]; e.currentTarget.value = ""; choose(selected); }} />
        <span className="hint" id={id + "-local"}>Choosing a file does not upload it or validate its contents.</span>
      </div>
      <p role="status" className={styles.message}>
        {feedback || (file ? <>Selected: <bdi>{file.name}</bdi> · {file.size.toLocaleString()} bytes. Not uploaded.</> : "")}
      </p>
      {file && <div className={styles.review}>
        <p id={id + "-confirm"}>Creating a paused workspace sends this file to the server for validation. Your current workspace stays selected.</p>
        <div className={styles.actions}>
          <button className="ghost" type="button" disabled={locked} onClick={() => {
            setFile(null); setFeedback("Selection cleared. No file was sent."); picker.current?.focus();
          }}>Clear selection</button>
          <button className="primary" type="button" disabled={locked} aria-describedby={id + "-confirm"} onClick={() => {
            if (locked || !file) return;
            setFile(null); setFeedback(""); heading.current?.focus(); void onRestore(file);
          }}>Create paused workspace</button>
        </div>
      </div>}
      {availability.available && !file && !feedback && notice && <p role="status">{notice}</p>}
    </div>
  </section>;
}
