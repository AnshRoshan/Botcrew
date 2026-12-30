// Validate the small model-free transport before displaying counts or source rows.
// A missing group is unavailable evidence, not a zero.
import { outcomes, sampleLimit, type RecordedRun, type ReviewWindow, type RunReview } from "./run-history-review.ts";

const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const count = (v: unknown): v is string => typeof v === "string" && /^(?:0|[1-9]\d{0,18})$/.test(v);
const instant = (v: unknown): v is string => typeof v === "string" &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(v) && Number.isFinite(Date.parse(v));
export const isRecordedRun = (v: unknown): v is RecordedRun => object(v) && typeof v.id === "string" &&
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v.id) && instant(v.completedAt) && outcomes.some(o => o === v.outcome);

export function isRunReview(v: unknown, period: ReviewWindow): v is RunReview {
  if (!object(v) || v.window !== period || !instant(v.from) || !instant(v.through) ||
      v.from > v.through || !count(v.undated) || !Array.isArray(v.groups) || v.groups.length !== outcomes.length) return false;
  const ids = new Set<string>();
  const from = v.from, through = v.through;
  return v.groups.every((g: unknown, i: number) => {
    if (!object(g) || g.outcome !== outcomes[i] || !count(g.total) || !Array.isArray(g.recent)) return false;
    // SQL returns the five newest (or every row when fewer than five).
    const n = BigInt(g.total);
    if (g.recent.length !== (n < BigInt(sampleLimit) ? Number(n) : sampleLimit)) return false;
    return g.recent.every((r: unknown) => {
      if (!isRecordedRun(r) || r.outcome !== g.outcome || r.completedAt < from || r.completedAt > through || ids.has(r.id)) return false;
      ids.add(r.id);
      return true;
    });
  });
}

export function recordedTotal(review: RunReview): string {
  return review.groups.reduce((sum, g) => sum + BigInt(g.total), BigInt(0)).toString();
}
