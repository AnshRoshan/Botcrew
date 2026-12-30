// Stored metadata is not trusted display text. Old or unsupported replies have no receipt.
export function directContextLabel(raw: unknown): string | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const count = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  if (!["estimatedInput", "estimatedOverhead", "outputReserve", "keptExchanges", "omittedExchanges", "orphanReplies"].every(k => count(r[k]))
    || !(r.window === null || count(r.window)) || !(r.lastRequestBodyBytes === null || count(r.lastRequestBodyBytes))
    || !(r.earlierRowsNotLoaded === null || typeof r.earlierRowsNotLoaded === "boolean")) return null;
  const earlier = r.earlierRowsNotLoaded === null ? "earlier history unknown" :
    r.earlierRowsNotLoaded ? "earlier rows not loaded" : "no earlier rows";
  const wire = r.lastRequestBodyBytes === null ? "no direct request sent" : r.lastRequestBodyBytes + " bytes in last direct request body";
  return "Local estimate: " + r.estimatedInput + " input tokens (including " + r.estimatedOverhead + " framing) + " +
    r.outputReserve + " reserved output; window " + (r.window ?? "unknown") + ". Prior exchanges: " +
    r.keptExchanges + " kept, " + r.omittedExchanges + " omitted" + (r.orphanReplies ? ", " + r.orphanReplies + " replies without a loaded question excluded" : "") +
    "; " + earlier + ". " + wire + ". Not provider token usage.";
}
