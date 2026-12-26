import { readCapped, validateFetchTarget, type FetchPolicy } from "../web-fetch.ts";
import type { DeliveryResult } from "../channels.ts";

// Restrict both registration and delivery to Discord's ordinary text-channel Execute Webhook
// endpoint. No thread selectors, overrides, alternate hosts, redirects or arbitrary API paths.
const ENDPOINT = /^https:\/\/discord\.com\/api\/(?:v10\/)?webhooks\/(\d{17,20})\/[A-Za-z0-9_-]{1,256}$/;
const RECEIPT_CAP = 64 * 1024;
const unconfirmed = (): DeliveryResult => ({
  ok: false, status: "FAILED", detail: "Discord delivery was not confirmed. Check the destination before sending again.",
});

export async function validateDiscordWebhook(raw: string, policy: FetchPolicy = {}) {
  if (!ENDPOINT.test(raw) || /\s/.test(raw)) return { error: "Use the unmodified HTTPS webhook URL copied from a Discord text channel." };
  return validateFetchTarget(raw, policy);
}

export async function deliverDiscordWebhook(
  raw: string, text: string, deps: FetchPolicy & { fetchImpl?: typeof fetch; timeoutMs?: number },
): Promise<DeliveryResult> {
  const target = await validateDiscordWebhook(raw, deps);
  if ("error" in target) return { ok: false, status: "REFUSED", detail: target.error };
  // Keep a final UTF-16 surrogate pair intact when the text cap cuts through it.
  const content = text.slice(0, 2000).replace(/[\uD800-\uDBFF]$/, "");
  if (!content.trim()) return { ok: false, status: "REFUSED", detail: "An empty Discord message will not be sent." };
  target.url.searchParams.set("wait", "true");
  try {
    // Execute Webhook does not accept an idempotency key. Never replay a timed-out or
    // unconfirmed POST; the surrounding delivery ledger records this outcome once.
    const response = await (deps.fetchImpl ?? fetch)(target.url, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(deps.timeoutMs ?? 8000),
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ content, allowed_mentions: { parse: [] }, flags: 4 }), // suppress embeds
    });
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => {});
      if (response.status >= 400 && response.status < 500) {
        return { ok: false, status: "FAILED", detail: `Discord rejected the delivery (HTTP ${response.status}); no retry was attempted.` };
      }
      return unconfirmed();
    }
    const bytes = await readCapped(response, RECEIPT_CAP + 1);
    if (bytes.length > RECEIPT_CAP) return unconfirmed();
    const receipt: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!receipt || typeof receipt !== "object" || !("id" in receipt) || typeof receipt.id !== "string" ||
        !/^\d{17,20}$/.test(receipt.id) || !("webhook_id" in receipt) || receipt.webhook_id !== target.url.pathname.split("/").at(-2)) return unconfirmed();
    return { ok: true, status: "DELIVERED", detail: "Discord confirmed the message." };
  } catch {
    // Network errors, malformed responses and upstream bodies can contain credentials.
    return unconfirmed();
  }
}
