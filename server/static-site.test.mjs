import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { createStaticSite } from "./static-site.mjs";

test("production static handler isolates build assets and hashes inline bootstrap scripts", async t => {
  const dir = mkdtempSync(join(tmpdir(), "nodehub-static-"));
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "index.html"), '<script>window.theme="dark"</script>');
  writeFileSync(join(dir, "assets", "app-test.js"), "export default 1;");
  mkdirSync(join(dir, "assets", "landing"));
  writeFileSync(join(dir, "assets", "landing", "overview-light-v1.webp"), Buffer.from("RIFF-test-WEBP"));
  writeFileSync(join(dir, "private.env"), "SECRET");
  const server = createServer(createStaticSite(dir));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); rmSync(dir, { recursive: true, force: true }); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const index = await fetch(url);
  assert.equal(index.status, 200);
  assert.equal(index.headers.get("cache-control"), "no-store");
  const policy = index.headers.get("content-security-policy");
  assert.match(policy, /script-src 'self' 'sha256-[A-Za-z0-9+/=]+' https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js/);
  assert.match(policy, /connect-src 'self' https:\/\/cloudflareinsights\.com\/cdn-cgi\/rum;/);
  for (const path of ["/private.env", "/assets/missing.js", "/assets/../private.env", "/assets/app.js.map"]) assert.equal((await fetch(url + path)).status, 404, path);
  assert.equal((await fetch(url, { method: "POST" })).status, 405);
  const asset = await fetch(url + "/assets/app-test.js");
  assert.match(asset.headers.get("cache-control"), /immutable/);
  assert.match(asset.headers.get("content-type"), /javascript/);
  for (const method of ["GET", "HEAD"]) {
    const preview = await fetch(url + "/assets/landing/overview-light-v1.webp", { method });
    assert.equal(preview.status, 200);
    assert.equal(preview.headers.get("content-type"), "image/webp");
    assert.match(preview.headers.get("cache-control"), /immutable/);
    assert.equal(preview.headers.get("x-content-type-options"), "nosniff");
    assert.equal(preview.headers.get("x-frame-options"), "DENY");
    assert.equal(preview.headers.get("content-security-policy"), policy);
    assert.equal(await preview.text(), method === "HEAD" ? "" : "RIFF-test-WEBP");
  }
});
