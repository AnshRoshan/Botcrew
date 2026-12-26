import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import https from "node:https";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { gzipSync } from "node:zlib";
import { approvedLookup, fetchWebReadHop, webReadRoute, type WebReadInit, type WebReadRoute } from "./web-read-route.ts";
import { webFetch } from "./web-fetch.ts";

test("web routing requires an explicit choice and never exposes setting values", async () => {
  for (const e of [
    {}, { AROVA_WEB_EGRESS_MODE: "off" }, { AROVA_WEB_EGRESS_MODE: "fixture-secret" },
    { AROVA_WEB_EGRESS_MODE: "direct", https_proxy: "fixture-secret" },
    { AROVA_WEB_EGRESS_MODE: "direct", NODE_OPTIONS: "--use-env-proxy" },
    { AROVA_WEB_EGRESS_MODE: "direct", NODE_TLS_REJECT_UNAUTHORIZED: "0" },
    { AROVA_WEB_EGRESS_MODE: "managed" },
    ...["http://fixture-secret.example", "https://gateway.example/fixture-secret", "https://bad%ZZ:fixture-secret@gateway.example"].map(value => ({ AROVA_WEB_EGRESS_MODE: "managed", AROVA_WEB_EGRESS_PROXY_URL: value })),
  ]) {
    const result = webReadRoute(e, []);
    assert.ok("error" in result); assert.doesNotMatch(result.error, /fixture-secret/);
  }
  assert.deepEqual(webReadRoute({ AROVA_WEB_EGRESS_MODE: "direct" }, []), { route: { kind: "direct" } });
  const configured = webReadRoute({ AROVA_WEB_EGRESS_MODE: "managed", AROVA_WEB_EGRESS_PROXY_URL: "https://user:p%40ss@gateway.example:8443/", NO_PROXY: "*" }, []);
  assert.deepEqual(configured, { route: { kind: "managed", proxy: "https://gateway.example:8443", token: "Basic " + Buffer.from("user:p@ss").toString("base64") } });
  const previous = process.env.AROVA_WEB_EGRESS_MODE;
  try {
    process.env.AROVA_WEB_EGRESS_MODE = "off";
    let resolved = false;
    const result = await webFetch("https://reader.test/", { lookup: async () => { resolved = true; return []; } });
    assert.equal(result.ok, false); assert.equal(resolved, false, "off must not resolve any name");
  } finally { if (previous === undefined) delete process.env.AROVA_WEB_EGRESS_MODE; else process.env.AROVA_WEB_EGRESS_MODE = previous; }
});

test("a direct connector returns only this hop's approved addresses, honoring family selection", () => {
  const lookup = approvedLookup("reader.test", ["192.0.2.3", "2001:db8::5", "192.0.2.3"]);
  lookup("reader.test", { all: true }, (err, records) => { assert.ifError(err); assert.deepEqual(records, [{ address: "192.0.2.3", family: 4 }, { address: "2001:db8::5", family: 6 }]); });
  lookup("READER.TEST", { family: 6 }, (err, address, family) => { assert.ifError(err); assert.equal(address, "2001:db8::5"); assert.equal(family, 6); });
  lookup("other.test", {}, err => assert.ok(err));
  approvedLookup("reader.test", [])("reader.test", {}, err => assert.ok(err));
});

test("public redirects require a fresh admission for each hostname before the next request", async () => {
  const looked: string[] = [], requested: string[] = [];
  const result = await webFetch("https://first.test/article", {
    lookup: async host => { looked.push(host); return host === "first.test" ? [{ address: "93.184.216.34", family: 4 }] : []; },
    fetchImpl: async url => { requested.push(String(url)); return new Response(null, { status: 302, headers: { location: "https://missing.test/article" } }); },
  });
  assert.deepEqual(looked, ["first.test", "missing.test"]); assert.deepEqual(requested, ["https://first.test/article"]); assert.equal(result.ok, false);
});

/** Transport-only fixture: use loopback directly below the public-admission layer; no live sites. */
test("direct and mandatory gateway routes preserve TLS identity, credentials and body behavior", { timeout: 45000 }, async t => {
  const tmp = mkdtempSync(join(tmpdir(), "arova-web-tls-")); t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const cert = (name: string, san: string) => {
    const key = join(tmp, name + ".key"), crt = join(tmp, name + ".crt");
    execFileSync("openssl", ["req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-x509", "-nodes", "-days", "1", "-keyout", key, "-out", crt, "-subj", "/CN=" + name, "-addext", "subjectAltName=" + san], { stdio: "ignore" });
    return { key: readFileSync(key), cert: readFileSync(crt, "utf8") };
  };
  const originCert = cert("reader.test", "DNS:reader.test,IP:127.0.0.1"), proxyCert = cert("gateway.test", "DNS:localhost");
  const trust = tls.getCACertificates("default");
  t.after(() => tls.setDefaultCACertificates(trust));
  const seen: { host?: string; sni?: string | false; auth?: string }[] = [];
  const origin = https.createServer(originCert, (req, res) => {
    seen.push({ host: req.headers.host, sni: (req.socket as tls.TLSSocket & { servername?: string | false }).servername, auth: req.headers["proxy-authorization"] });
    res.writeHead(200, { "content-type": "text/plain", "content-encoding": "gzip" });
    res.end(gzipSync("fixture excerpt"));
  });
  const start = async (server: https.Server) => {
    const sockets = new Set<import("node:stream").Duplex>();
    server.on("connection", s => { sockets.add(s); s.once("close", () => sockets.delete(s)); });
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    t.after(() => { for (const s of sockets) s.destroy(); return new Promise<void>(r => server.close(() => r())); });
    return (server.address() as net.AddressInfo).port;
  };
  const op = await start(origin);
  const gateway = https.createServer(proxyCert);
  const connectCalls: { host?: string; auth?: string }[] = [];
  let gatewayAllows = true;
  gateway.on("connect", (req, client, head) => {
    client.on("error", () => {});
    connectCalls.push({ host: req.url, auth: req.headers["proxy-authorization"] });
    if (!gatewayAllows || req.url !== "reader.test:" + op) { client.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); return; }
    const target = net.connect(op, "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n"); if (head.length) target.write(head); target.pipe(client); client.pipe(target);
    });
    target.on("error", () => client.destroy()); client.on("close", () => target.destroy());
  });
  const pp = await start(gateway);
  const init = (): WebReadInit => ({ redirect: "manual", signal: AbortSignal.timeout(6000), headers: { accept: "text/plain" } });
  const target = (host = "reader.test") => ({ url: new URL("https://" + host + ":" + op + "/article"), ips: ["127.0.0.1"] });
  const direct: WebReadRoute = { kind: "direct" };
  const managed: WebReadRoute = { kind: "managed", proxy: "https://localhost:" + pp, token: "Basic " + Buffer.from("fixture:only").toString("base64") };
  // Neither private test issuer is trusted at startup. No verification-disable flag is used.
  await assert.rejects(fetchWebReadHop(direct, target(), init()));
  tls.setDefaultCACertificates([...trust, originCert.cert]);
  assert.equal(await (await fetchWebReadHop(direct, target(), init())).text(), "fixture excerpt");
  await assert.rejects(fetchWebReadHop(direct, target("wrong.test"), init()));
  await assert.rejects(fetchWebReadHop(managed, target(), init())); assert.equal(connectCalls.length, 0);
  tls.setDefaultCACertificates([...trust, proxyCert.cert]);
  await assert.rejects(fetchWebReadHop(managed, target(), init())); assert.equal(seen.length, 1);
  tls.setDefaultCACertificates([...trust, originCert.cert, proxyCert.cert]);
  assert.equal(await (await fetchWebReadHop(managed, target(), init())).text(), "fixture excerpt");
  assert.deepEqual(connectCalls.at(-1), { host: "reader.test:" + op, auth: managed.token });
  for (const entry of seen) assert.deepEqual(entry, { host: "reader.test:" + op, sni: "reader.test", auth: undefined });
  const stopped = AbortSignal.abort();
  await assert.rejects(fetchWebReadHop(direct, target(), { ...init(), signal: stopped }));
  assert.equal(seen.length, 2, "a pre-cancelled read never reaches the fixture");
  // A reachable fixture is still never contacted if its mandatory gateway declines the route.
  gatewayAllows = false;
  await assert.rejects(fetchWebReadHop(managed, target("127.0.0.1"), init())); assert.equal(seen.length, 2);
});
