import { test } from "node:test";
import assert from "node:assert/strict";
import { deliverToChannel, prepareWebhookChannelTarget, redactTarget, type ChannelEvent } from "../channels.ts";

const key = "a".repeat(64);
const webhookId = "123456789012345678";
const token = "synthetic_webhook_token";
const url = `https://discord.com/api/webhooks/${webhookId}/${token}`;
const lookup = async (host: string) => {
  assert.equal(host, "discord.com");
  return [{ address: "93.184.216.34", family: 4 }];
};
const event: ChannelEvent = { kind: "digest", title: "Digest", status: "COMPLETE", summary: "@everyone " + "a".repeat(1989) + "😀" };
const register = () => prepareWebhookChannelTarget("discord", url, key, false, { lookup });
const channel = (target: string) => ({ kind: "discord", name: "Status", target });

test("registering Discord requires encryption and an exact ordinary Discord webhook endpoint", async () => {
  for (const invalid of [
    url + "?thread_id=123", url + "#test", url + "/messages/1", url + "/slack",
    url.replace(webhookId, "not-an-id"), url.replace("https:", "http:"), url.replace("discord.com", "discord.example"),
    url.replace("discord.com", "discord.com:8443"), url.replace("discord.com", "user@discord.com"), url.replace("/api/", "/anything/../api/"),
  ]) {
    let dns = 0;
    await assert.rejects(prepareWebhookChannelTarget("discord", invalid, key, true, { lookup: async () => { dns++; return []; } }), /Discord text channel/);
    assert.equal(dns, 0);
  }
  await assert.rejects(prepareWebhookChannelTarget("discord", url, key, true, { lookup: async () => [{ address: "127.0.0.1", family: 4 }] }), /private or reserved/);
  await assert.rejects(prepareWebhookChannelTarget("discord", url, undefined, false, { lookup }), /CREDENTIAL_ENCRYPTION_KEY/);
  await assert.rejects(prepareWebhookChannelTarget("discord", url, "invalid", true, { lookup }), /CREDENTIAL_ENCRYPTION_KEY/);
  const sealed = await register();
  assert.ok(!sealed.includes(token) && !sealed.includes(webhookId));
  assert.equal(redactTarget(sealed), "discord.com/…");
});

test("delivery sends one bounded mention-safe message and requires a matching webhook receipt", async () => {
  const target = await register();
  let calls = 0;
  const out = await deliverToChannel(channel(target), event, { credentialKey: key, lookup, fetchImpl: async (input, init) => {
    calls++;
    assert.equal(String(input), url + "?wait=true");
    assert.equal(init?.method, "POST");
    assert.equal(init?.redirect, "error");
    const payload = JSON.parse(String(init?.body));
    assert.deepEqual(payload, { content: event.summary.slice(0, 1999), allowed_mentions: { parse: [] }, flags: 4 });
    return Response.json({ id: "223456789012345678", webhook_id: webhookId, content: "not copied to diagnostics" });
  } });
  assert.equal(calls, 1);
  assert.deepEqual(out, { ok: true, status: "DELIVERED", detail: "Discord confirmed the message." });
});

test("wrong keys, unencrypted targets and empty Discord digests make no request", async () => {
  const target = await register();
  for (const [row, k, text] of [[target, "b".repeat(64), "sample"], [url, key, "sample"], [target, key, " "]]) {
    let calls = 0;
    const out = await deliverToChannel(channel(row), { ...event, summary: text }, { credentialKey: k, lookup, fetchImpl: async () => { calls++; throw Error("unexpected"); } });
    assert.equal(calls, 0);
    assert.equal(out.status, "REFUSED");
    assert.ok(!out.detail.includes(token));
  }
});

test("never retries or leaks upstream material on any unconfirmed Discord outcome", async () => {
  const target = await register();
  for (const response of [
    () => { throw new Error(url); },
    () => new Response(null, { status: 204 }),
    () => new Response(token, { status: 302, headers: { location: "https://example.invalid" } }),
    () => new Response(token, { status: 429, headers: { "retry-after": "1" } }),
    () => new Response(token, { status: 503 }),
    () => new Response(token),
    () => Response.json({ id: "223456789012345678", webhook_id: "323456789012345678" }),
    () => Response.json({ id: "223456789012345678", webhook_id: webhookId, big: "x".repeat(65536) }),
  ]) {
    let calls = 0;
    const out = await deliverToChannel(channel(target), event, { credentialKey: key, lookup, attempts: 3, retryDelayMs: 0,
      fetchImpl: async () => { calls++; return response(); } });
    assert.equal(calls, 1);
    assert.equal(out.status, "FAILED");
    assert.ok(!out.detail.includes(token) && !out.detail.includes(webhookId));
  }
});
