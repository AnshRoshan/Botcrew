/** Only label a stored step status; never infer successful execution from its title or details. */
export function recordedStepStatus(status: unknown, sample: boolean): string {
  if (sample) return "Sample record";
  switch (status) {
    case "COMPLETED": return "Recorded: completed";
    case "FAILED": return "Recorded: failed";
    case "CANCELLED": return "Recorded: cancelled";
    case "TIMED_OUT": return "Recorded: timed out";
    case "SKIPPED": return "Recorded: skipped";
    case "RUNNING": return "Recorded: running";
    case "WAITING_FOR_TOOL": return "Recorded: waiting for tool";
    case "QUEUED": return "Recorded: queued";
    case "PENDING": return "Recorded: pending";
    default: return "Recorded status unavailable";
  }
}
