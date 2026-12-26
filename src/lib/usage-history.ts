/** Retained model_usage rows are aggregate counters, not a per-request or billing ledger. */
const DAY_MS = 86_400_000;
export const USAGE_ROW_LIMIT = 2048;

function utcMidnight(day: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const ms = Date.parse(day + "T00:00:00.000Z");
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === day ? ms : null;
}
export function usageRange(query: URLSearchParams, now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  if (query.getAll("from").length > 1 || query.getAll("through").length > 1) return null;
  const from = query.get("from"), through = query.get("through");
  if (from === null && through === null) {
    return { from: new Date(utcMidnight(today)! - 29 * DAY_MS).toISOString().slice(0, 10), through: today };
  }
  if (from === null || through === null || through > today) return null;
  const a = utcMidnight(from), b = utcMidnight(through);
  return a !== null && b !== null && a <= b && b - a <= 30 * DAY_MS ? { from, through } : null;
}
export type UsageRow = { day: string; provider: string | null; calls: number; inputTokens: number; outputTokens: number; estimated: boolean };
export function usageReport(period: { from: string; through: string }, records: UsageRow[]) {
  const rows = records.map(r => ({
    day: r.day, provider: r.provider, calls: r.calls, inputTokens: r.inputTokens, outputTokens: r.outputTokens,
    tokenEvidence: r.estimated ? "includes-estimates" : "provider-reported",
  }));
  return {
    format: "arova.retained-model-usage.v1", period: { ...period, timezone: "UTC", inclusive: true },
    basis: "Retained workspace counters, not invoices or per-seat activity. Missing rows do not prove zero usage. An unrecognized provider identifier is omitted (null), not assigned to another provider. An estimated row may mix reported and estimated tokens.",
    totals: !rows.length ? null : {
      calls: rows.reduce((n, r) => n + r.calls, 0), inputTokens: rows.reduce((n, r) => n + r.inputTokens, 0),
      outputTokens: rows.reduce((n, r) => n + r.outputTokens, 0),
      tokenEvidence: records.some(r => r.estimated) ? "includes-estimates" : "provider-reported",
    },
    rows,
  };
}
