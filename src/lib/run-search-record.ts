export const RUN_SEARCH_PAGE_SIZE = 64;
export const RUN_SEARCH_TITLE_SIZE = 512;
export const runSearchStatuses = ["QUEUED", "RUNNING", "WAITING_FOR_TOOL", "COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT", "SKIPPED"] as const;
export type RunSearchStatus = typeof runSearchStatuses[number] | "UNCLASSIFIED";
export type RunSearchRecord = { id: string; agentId: string; title: string; status: RunSearchStatus; startedAt: string; truncated: boolean };

export function isRunSearchStatus(value: unknown): value is RunSearchStatus {
  return value === "UNCLASSIFIED" || runSearchStatuses.some(status => status === value);
}
