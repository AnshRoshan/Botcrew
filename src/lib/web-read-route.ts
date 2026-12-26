/** Only for Botcrew's public web reader. Never install a process-wide dispatcher. */
import { isIP, type LookupFunction } from "node:net";
import { Agent, ProxyAgent, fetch as transportFetch, type Response as TransportResponse } from "undici";

export type WebReadRoute = { kind: "direct" } | { kind: "managed"; proxy: string; token?: string };
type RouteResult = { route: WebReadRoute } | { error: string };
export type WebReadResponse = Response | TransportResponse;
export type WebReadInit = { redirect: "manual"; signal: AbortSignal; headers: Record<string, string> };

/** Configuration errors deliberately never interpolate environment values. */
export function webReadRoute(env: Record<string, string | undefined> = process.env, argv: string[] = process.execArgv): RouteResult {
  const mode = env.AROVA_WEB_EGRESS_MODE?.trim();
  if (!mode || mode === "off") return { error: "Public web reads are off. Ask your administrator to set AROVA_WEB_EGRESS_MODE to direct or managed." };
  if (mode !== "direct" && mode !== "managed") return { error: "Invalid AROVA_WEB_EGRESS_MODE. Choose off, direct, or managed." };
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === "0") return { error: "Public web reads require TLS certificate verification. Remove the insecure Node TLS override." };
  if (mode === "direct") {
    const hasProxy = ["AROVA_WEB_EGRESS_PROXY_URL", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]
      .some(key => Boolean(env[key]?.trim())) || env.NODE_USE_ENV_PROXY === "1" ||
      (env.NODE_OPTIONS ?? "").split(/\s+/u).some(option => option.replace(/['"]/gu, "") === "--use-env-proxy") || argv.includes("--use-env-proxy");
    if (hasProxy) return { error: "Direct public web reads conflict with the configured proxy. Choose managed routing or remove the proxy settings for an intentionally direct deployment." };
    return { route: { kind: "direct" } };
  }
  try {
    const proxy = new URL(env.AROVA_WEB_EGRESS_PROXY_URL ?? "");
    if (proxy.protocol !== "https:" || proxy.pathname !== "/" || proxy.search || proxy.hash) throw new Error();
    const username = decodeURIComponent(proxy.username), password = decodeURIComponent(proxy.password);
    if (username.includes(":") || /[\x00-\x1f\x7f]/u.test(username + password)) throw new Error();
    const token = username || password ? `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}` : undefined;
    return { route: { kind: "managed", proxy: proxy.origin, ...(token && { token }) } };
  } catch {
    return { error: "Managed public web reads require AROVA_WEB_EGRESS_PROXY_URL to be a valid HTTPS proxy origin." };
  }
}

/** Node may request one address or all candidates for family selection. Never resolve a second time. */
export function approvedLookup(host: string, ips: readonly string[]): LookupFunction {
  const records = [...new Set(ips)].map(address => ({ address, family: isIP(address) }));
  return (hostname, options, callback) => {
    const family = options.family === "IPv4" ? 4 : options.family === "IPv6" ? 6 : options.family;
    const allowed = hostname.toLowerCase() === host.toLowerCase() ? records.filter(record => record.family && (!family || family === record.family)) : [];
    if (!allowed.length) { callback(new Error("No approved endpoint."), "", 0); return; }
    if (options.all) callback(null, allowed);
    else callback(null, allowed[0].address, allowed[0].family);
  };
}

/** target is already admitted for THIS hop. A dispatcher is never reused after a redirect. */
export async function fetchWebReadHop(route: WebReadRoute, target: { url: URL; ips: string[] }, init: WebReadInit): Promise<TransportResponse> {
  const dispatcher = route.kind === "direct"
    ? new Agent({ connect: { lookup: approvedLookup(target.url.hostname, target.ips), rejectUnauthorized: true } })
    : new ProxyAgent({ uri: route.proxy, token: route.token, proxyTls: { rejectUnauthorized: true }, requestTls: { rejectUnauthorized: true } });
  try {
    // Keep the original URL: Host, SNI and peer identity still describe the intended origin.
    return await transportFetch(target.url.href, { ...init, dispatcher });
  } finally {
    // Graceful close waits for the caller's bounded reader/cancellation, without delaying headers.
    void dispatcher.close().catch(() => dispatcher.destroy()).catch(() => {});
  }
}
