/** Transport contains only recorded outcomes. Never return titles, summaries, steps or tool payloads. */
export const outcomes = ["completed", "failed", "cancelled", "timed_out", "unclassified"] as const;
export type Outcome = typeof outcomes[number];
export type ReviewWindow = "24h" | "7d";
export const sampleLimit = 5;
export interface RecordedRun { id: string; completedAt: string; outcome: Outcome }
export interface RunReview {
  window: ReviewWindow; from: string; through: string; undated: string;
  groups: { outcome: Outcome; total: string; recent: RecordedRun[] }[];
}
export type ReviewInput = { window: ReviewWindow; runId?: string };

export function parseRunReview(input: URLSearchParams): ReviewInput | null {
  const window = input.get("window");
  if ((window !== "24h" && window !== "7d") || input.getAll("window").length !== 1 ||
    [...input.keys()].some(k => k !== "window" && k !== "runId") || input.getAll("runId").length > 1) return null;
  const runId = input.get("runId");
  return runId === null ? { window } : /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(runId) ? { window, runId } : null;
}
