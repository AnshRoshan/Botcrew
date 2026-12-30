// Local estimates for ordinary text completions; not provider token counts or a model capability probe.
type TextMessage = { role: string; content: string };
type HistoryRow = TextMessage & { kind?: string };
export type ContextCoverage = {
  estimatedInput: number; estimatedOverhead: number; outputReserve: number; window: number | null;
  keptExchanges: number; omittedExchanges: number; orphanReplies: number;
  earlierRowsNotLoaded: boolean | null; lastRequestBodyBytes: number | null;
};
type Args = {
  instructions: string; memory?: string; history: HistoryRow[]; window: number; outputReserve: number;
  earlierRowsNotLoaded: boolean | null;
};
type Plan = { ok: true; messages: TextMessage[]; coverage: ContextCoverage } |
  { ok: false; reason: string; coverage: ContextCoverage };

// Fixed three-token reply framing plus four framing tokens per message. Text is estimated
// from UTF-8 bytes / 4, rounded up per message. Neither heuristic is an upper bound.
const textCost = (s: string) => Math.ceil(Buffer.byteLength(s, "utf8") / 4);
const overheadPerMessage = 4;
const sum = (messages: TextMessage[]) =>
  messages.reduce((n, m) => n + textCost(m.content) + overheadPerMessage, 0);

export function planDirectText(input: Args): Plan {
  const { history, outputReserve, earlierRowsNotLoaded } = input;
  const latest = history.at(-1);
  if (!latest || latest.role !== "user") throw new Error("Direct text planning requires a current user message");
  const groupList: TextMessage[][] = [];
  let orphanReplies = 0;
  for (const row of history.slice(0, -1)) {
    if (row.kind === "provider_error") continue;
    const m = { role: row.role, content: row.content };
    if (row.role === "user") groupList.push([m]);
    else if (row.role === "assistant") {
      if (groupList.length) groupList[groupList.length - 1].push(m);
      else orphanReplies++;
    }
  }
  const prefix: TextMessage[] = [{ role: "system", content: input.instructions }];
  if (input.memory) prefix.push({ role: "user", content: input.memory });
  const current = { role: "user", content: latest.content };
  const mandatory = [...prefix, current];
  const window = Number.isSafeInteger(input.window) && input.window > 0 ? input.window : null;
  const coverage: ContextCoverage = {
    estimatedInput: 3 + sum(mandatory), estimatedOverhead: 3 + mandatory.length * overheadPerMessage,
    outputReserve, window, keptExchanges: 0, omittedExchanges: groupList.length, orphanReplies,
    earlierRowsNotLoaded, lastRequestBodyBytes: null,
  };
  if (window === null) return { ok: false, reason: "No valid local context window is available for this seat. Check its provider configuration.", coverage };
  if (coverage.estimatedInput + outputReserve > window) return {
    ok: false, reason: "The required instructions, current message and output allowance exceed this seat’s estimated context window. Shorten the message or attachments, or adjust the seat’s settings.", coverage,
  };
  // Keep the longest contiguous suffix of complete loaded exchanges. Never skip a recent
  // large exchange to include a smaller older one, nor keep an orphan from the load boundary.
  let start = groupList.length;
  while (start > 0) {
    const exchange = groupList[start - 1], cost = sum(exchange);
    if (coverage.estimatedInput + cost + outputReserve > window) break;
    coverage.estimatedInput += cost;
    coverage.estimatedOverhead += exchange.length * overheadPerMessage;
    coverage.keptExchanges++; coverage.omittedExchanges--; start--;
  }
  return { ok: true, messages: [...prefix, ...groupList.slice(start).flat(), current], coverage };
}
