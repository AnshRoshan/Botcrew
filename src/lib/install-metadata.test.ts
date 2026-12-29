import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../../", import.meta.url);

test("install metadata discovers the standalone manifest and valid local raster icons", async () => {
  const layout = await readFile(new URL("src/app/layout.tsx", root), "utf8");
  assert.match(layout, /manifest:\s*"\/manifest\.webmanifest"/);
  assert.match(layout, /apple:\s*\[\{\s*url:\s*"\/apple-touch-icon\.png",\s*sizes:\s*"180x180"/);
  const manifest = JSON.parse(await readFile(new URL("public/manifest.webmanifest", root), "utf8"));
  assert.equal(manifest.name, "Botcrew workspace");
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.display, "standalone");
  for (const icon of manifest.icons) {
    assert.match(icon.src, /^\/[a-z0-9.-]+$/);
  }
  for (const [path, size] of [["/icon-192.png", 192], ["/icon-512.png", 512], ["/apple-touch-icon.png", 180]] as const) {
    if (size !== 180) assert.ok(manifest.icons.some((icon: { src: string; sizes: string; type: string; purpose: string }) =>
      icon.src === path && icon.sizes === `${size}x${size}` && icon.type === "image/png" && icon.purpose === "any"));
    const bytes = await readFile(new URL(`public${path}`, root));
    assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(bytes.subarray(12, 16).toString(), "IHDR");
    assert.equal(bytes.readUInt32BE(16), size);
    assert.equal(bytes.readUInt32BE(20), size);
  }
});
