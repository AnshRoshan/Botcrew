// Loaded ONLY by the disposable auth QA server via node --import. Never send a provider request.
import dns from "node:dns";
import promises from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";

const fixtureHost = "discord.com";
const lookup = promises.lookup.bind(promises);
promises.lookup = (host, ...args) => host === fixtureHost
  ? Promise.resolve([{ address: "93.184.216.34", family: 4 }])
  : lookup(host, ...args);

// An HTTP client that misses the synthetic fetch below must not resolve/connect to Discord.
const lookupSocket = dns.lookup.bind(dns);
dns.lookup = (host, ...args) => {
  if (host === fixtureHost) throw new Error("Real Discord connections are forbidden in this fixture.");
  return lookupSocket(host, ...args);
};
syncBuiltinESMExports();

const fetchOther = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const u = new URL(input instanceof Request ? input.url : String(input));
  if (u.hostname !== fixtureHost) return fetchOther(input, init);
  if (u.href === "https://discord.com/api/webhooks/123456789012345678/synthetic_queue_fixture?wait=true") {
    console.info("DISCORD_FIXTURE_AMBIGUOUS_ATTEMPT");
    return new Response("synthetic-untrusted-response", { status: 503 });
  }
  const req = new Request(input, init);
  if (u.href !== "https://discord.com/api/webhooks/123456789012345678/synthetic_http_fixture?wait=true" ||
      req.method !== "POST" || req.redirect !== "error") return new Response(null, { status: 400 });
  const p = await req.json();
  if (typeof p.content !== "string" || !p.content.includes("test delivery") ||
      JSON.stringify(p.allowed_mentions) !== '{"parse":[]}' || p.flags !== 4) return new Response(null, { status: 400 });
  return Response.json({ id: "223456789012345678", webhook_id: "123456789012345678" });
};
