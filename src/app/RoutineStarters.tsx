"use client";

import { useId, useRef, useState } from "react";
import { applyRoutineStarter, hasCustomRoutineDraft, ROUTINE_STARTERS, routineDraftIdentity, type RoutineStarterId, type RoutineDraft } from "@/lib/routine-starters";

/** Local editable drafts only. The existing dialog owns validation, permission,
 * scheduler preview and the explicit Save routine operation. */
export function RoutineStarters({ value, disabled, onChange }: { value: RoutineDraft; disabled: boolean; onChange: (value: RoutineDraft) => void }) {
  const picker = useId();
  const description = useId();
  const applyButton = useRef<HTMLButtonElement>(null);
  const [selected, setSelected] = useState<RoutineStarterId>("priorities");
  const [pending, setPending] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const template = ROUTINE_STARTERS.find(item => item.id === selected)!;
  const key = routineDraftIdentity(value, selected);
  const confirming = pending === key;

  function apply() {
    if (disabled) return;
    if (hasCustomRoutineDraft(value) && !confirming) {
      setPending(key);
      setNotice("");
      return;
    }
    // A changed seat, schedule, recipe, name or prompt invalidates confirmation.
    onChange(applyRoutineStarter(value, selected));
    setPending(null);
    setNotice("Template filled. Review or edit the fields below before saving.");
  }
  return <details className="routine-starters" onToggle={event => { if (!event.currentTarget.open) { setPending(null); setNotice(""); } }}>
    <summary>Start from a template</summary>
    <div className="field">
      <label htmlFor={picker}>Template</label>
      <select id={picker} disabled={disabled} value={selected} aria-describedby={description}
        onChange={event => { setSelected(event.target.value as RoutineStarterId); setPending(null); setNotice(""); }}>
        {ROUTINE_STARTERS.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      <p className="hint" id={description}>{template.preview} Suggested schedule: {template.schedule}.</p>
      <p className="hint">Text only, using recent agent conversation context. Applying fills the name, prompt and schedule; it keeps your selected agent and does not save or run anything.</p>
    </div>
    {confirming && <p className="hint" role="alert">This will replace the name, prompt and schedule in your current draft.</p>}
    <button type="button" disabled={disabled} className="ghost" ref={applyButton} onClick={apply}>{confirming ? "Replace draft fields" : "Use template"}</button>
    {confirming && <button type="button" className="ghost" onClick={() => { setPending(null); applyButton.current?.focus(); }}>Keep existing draft</button>}
    <p className="hint" role="status" aria-live="polite">{notice}</p>
  </details>;
}
