"use client";

import type { KeyboardEvent } from "react";
import styles from "./AutomationStudio.module.css";

export type AutomationTab = "routines" | "runs" | "evals" | "goals" | "always-on";

const SECTIONS: { id: AutomationTab; label: string }[] = [
  { id: "routines", label: "Routines" },
  { id: "runs", label: "Runs" },
  { id: "evals", label: "Evals" },
  { id: "goals", label: "Goals" },
  { id: "always-on", label: "24/7 control room" },
];

export function AutomationTabs({ value, onChange, counts }: {
  value: AutomationTab;
  onChange: (tab: AutomationTab) => void;
  counts: Record<Exclude<AutomationTab, "always-on">, number>;
}) {
  function move(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = SECTIONS.length - 1;
    const next = event.key === "Home" ? 0 : event.key === "End" ? last
      : event.key === "ArrowRight" ? (index + 1) % SECTIONS.length
      : event.key === "ArrowLeft" ? (index + last) % SECTIONS.length : null;
    if (next === null) return;
    event.preventDefault();
    const item = SECTIONS[next];
    onChange(item.id);
    document.getElementById(`automation-tab-${item.id}`)?.focus();
  }

  return <div className={styles.tabs} role="tablist" aria-label="Automation sections">
    {SECTIONS.map(({ id, label }, index) => <button
      type="button" key={id} id={`automation-tab-${id}`}
      role="tab" aria-selected={value === id} aria-controls="automation-content"
      tabIndex={value === id ? 0 : -1} onClick={() => onChange(id)} onKeyDown={e => move(e, index)}>
      {label}{id !== "always-on" && <span>{counts[id]}</span>}
    </button>)}
  </div>;
}
