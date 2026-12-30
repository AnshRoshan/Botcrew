/** Presentation of recorded eval evidence, not a claim that an ordinary task was independently verified. */
export type RunEvalBasis = {
  id: string;
  agentId: string;
  status: string;
  completedAt: string | null;
  sample: boolean;
};
export type RecentEvalBasis = {
  runId: string | null;
  agentId: string;
  status: string;
  score: number;
};
export type RunVerificationEvidence =
  | "unknown"
  | "eval-passed"
  | "eval-failed"
  | "eval-skipped"
  | "eval-error";

const descriptions: Record<RunVerificationEvidence, { label: string; detail: string }> = {
  unknown: { label: "Verification unknown", detail: "The recent records do not establish a matching scored eval or independent verification." },
  "eval-passed": { label: "Recorded eval passed", detail: "A linked eval recorded a pass. This does not establish independent verification of the requested work." },
  "eval-failed": { label: "Recorded eval failed", detail: "A linked eval recorded a failure." },
  "eval-skipped": { label: "Recorded eval skipped", detail: "A linked eval was skipped; no scored verification result was recorded." },
  "eval-error": { label: "Recorded eval errored", detail: "A linked eval recorded an error; no scored verification result was recorded." },
};

/** Use only the board's already-authorized, workspace-scoped records. This is not an auth boundary.
 * Absence in its bounded history is unknown (not evidence that verification was not requested).
 * A terminal run status, step status, or agent version is not an independent check.
 */
export function describeRunVerification(run: RunEvalBasis | null, recentResults: readonly RecentEvalBasis[]) {
  let kind: RunVerificationEvidence = "unknown";
  if (run && !run.sample && run.id && run.agentId && run.completedAt && Number.isFinite(Date.parse(run.completedAt))) {
    const linked = recentResults.filter(r => r.runId === run.id);
    if (linked.length === 1 && linked[0].agentId === run.agentId) {
      const { status, score } = linked[0];
      if (status === "PASS" && score === 1 && run.status === "COMPLETED") kind = "eval-passed";
      if (status === "FAIL" && score === 0 && run.status === "FAILED") kind = "eval-failed";
      if (status === "SKIPPED" && score === 0 && run.status === "FAILED") kind = "eval-skipped";
      if (status === "ERROR" && score === 0 && run.status === "FAILED") kind = "eval-error";
    }
  }
  return { kind, ...descriptions[kind] };
}
