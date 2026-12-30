/** The read-only history action looks one row ahead so a last full page is not mistaken for more. */
export const HISTORY_PAGE_SIZE = 100;
export function earlierPage<T>(newestFirst: readonly T[]): { earlier: T[]; earlierHasMore: boolean } {
  return { earlier: newestFirst.slice(0, HISTORY_PAGE_SIZE).reverse(), earlierHasMore: newestFirst.length > HISTORY_PAGE_SIZE };
}

/** Merge successive pages without replacing the newer messages or duplicating any row. */
export function mergeEarlierMessages<T extends { id: string }>(current: readonly T[], earlier: readonly T[]): T[] {
  const seen = new Set(current.map(m => m.id));
  const unique = earlier.filter(m => {
    if (seen.has(m.id)) return false;
    seen.add(m.id);
    return true;
  });
  return [...unique, ...current];
}

/** Memory proposals have their own panel above the seat thread. Group only the
 * messages that actually render in the conversation, while preserving their order.
 * Use the local calendar date (including the year) as the key, not its display label. */
export function seatConversationTimeline<T extends { kind: string; createdAt: string }>(
  messages: readonly T[], labelDay: (timestamp: string) => string,
): { message: T; heading: string | null }[] {
  const rows: { message: T; heading: string | null }[] = [];
  let previousDay: string | undefined;
  for (const message of messages) {
    if (message.kind === "memory_proposal") continue;
    const day = new Date(message.createdAt).toDateString();
    rows.push({ message, heading: day === previousDay ? null : labelDay(message.createdAt) });
    previousDay = day;
  }
  return rows;
}

/** Plain Enter sends; Shift+Enter makes a new line. Enter confirming IME composition never sends.
 * Legacy key code 229 covers keyboards where the native composition flag is already cleared. */
export function submitComposerOnEnter(event: {
  key: string;
  shiftKey: boolean;
  nativeEvent: { isComposing: boolean; keyCode: number };
  currentTarget: { form: { requestSubmit(): void } | null };
  preventDefault(): void;
}): void {
  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
  event.preventDefault();
  event.currentTarget.form?.requestSubmit();
}
