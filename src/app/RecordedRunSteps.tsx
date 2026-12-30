import { recordedStepStatus } from "@/lib/recorded-step-status";
import styles from "./RecordedRunSteps.module.css";

export type RecordedStep = { id: string; runId: string; title: string; detail: string; createdAt: string; status?: string | null };

function StepTime({ value }: { value: string }) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ?
    <time dateTime={value}>{date.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</time> :
    <span>Time unavailable</span>;
}

/** Display only step records already selected for this run from the authorized board snapshot. */
export function RecordedRunSteps({ steps, sample }: { steps: readonly RecordedStep[]; sample: boolean }) {
  return <section aria-label="Recent recorded steps" className={styles.panel}>
    <header>
      <h3>Recent recorded steps</h3>
      <span>{steps.length} shown</span>
    </header>
    <p>These entries come from the latest loaded workspace board’s bounded history. A step status is a stored record, not independent verification of the work.</p>
    {steps.length ? <ul className={styles.list}>
      {steps.map(step => <li key={step.id} className={styles.step}>
        <div className={styles.meta}>
          <span className={styles.status}>{recordedStepStatus(step.status, sample)}</span>
          <StepTime value={step.createdAt} />
        </div>
        <strong>{step.title}</strong>
        {step.detail && <div className={styles.detail}>{step.detail}</div>}
      </li>)}
    </ul> : <p className={styles.empty}>No matching steps in this recent history. Older records may be outside the board’s window.</p>}
  </section>;
}
