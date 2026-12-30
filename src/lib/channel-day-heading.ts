/** The display label is not a calendar key: the same weekday, month and day
 * recurs in different years. Group consecutive visible posts by their full
 * local calendar date, and make noncurrent years explicit when displayed. */
export function channelDayHeading(createdAt: string, previousCreatedAt?: string, currentYear = new Date().getFullYear()): string | null {
  const day = new Date(createdAt);
  if (previousCreatedAt !== undefined && day.toDateString() === new Date(previousCreatedAt).toDateString()) return null;
  const options: Intl.DateTimeFormatOptions = { weekday: "long", month: "short", day: "numeric" };
  if (day.getFullYear() !== currentYear) options.year = "numeric";
  return day.toLocaleDateString("en-US", options);
}
