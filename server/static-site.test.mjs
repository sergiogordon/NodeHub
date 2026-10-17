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
  writeFileSync(join(dir, "index.html"), '<div id="root"></div><script>window.theme="dark"</script>');
  writeFileSync(join(dir, "assets", "app-test.js"), "export default 1;");
  mkdirSync(join(dir, "assets", "landing"));
  writeFileSync(join(dir, "assets", "landing", "overview-light-v1.webp"), Buffer.from("RIFF-test-WEBP"));
  writeFileSync(join(dir, "robots.txt"), "User-agent: *\nDisallow: /api/\n");
  writeFileSync(join(dir, "sitemap.xml"), "<urlset />");
  writeFileSync(join(dir, "llms.txt"), "# NodeHub\n");
  mkdirSync(join(dir, "docs"));
  writeFileSync(join(dir, "docs", "license-pass.md"), "# NodeHub License Pass\n");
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
  assert.match(policy, /upgrade-insecure-requests/);
  assert.equal(index.headers.get("permissions-policy"), "camera=(), geolocation=(), microphone=()");
  assert.equal((await fetch(url + "/privacy")).status, 200);
  assert.equal((await fetch(url + "/terms")).status, 200);
  assert.equal(await (await fetch(url + "/robots.txt")).text(), "User-agent: *\nDisallow: /api/\n");
  assert.equal(await (await fetch(url + "/sitemap.xml")).text(), "<urlset />");
  assert.equal(await (await fetch(url + "/llms.txt")).text(), "# NodeHub\n");
  assert.equal((await fetch(url + "/llms.txt")).headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(await (await fetch(url + "/docs/license-pass.md")).text(), "# NodeHub License Pass\n");
  assert.equal(await (await fetch(url + "/docs/license-pass")).text(), "# NodeHub License Pass\n");
  assert.equal((await fetch(url + "/docs/license-pass.md")).headers.get("content-type"), "text/markdown; charset=utf-8");
  const missingPage = await fetch(url + "/missing-page");
  assert.equal(missingPage.status, 404);
  assert.match(await missingPage.text(), /id="root"/);
  // An extensionless miss under /assets/ stays an empty 404 rather than
  // becoming a page-shaped response with the entry document.
  const missingAssetPage = await fetch(url + "/assets/missing");
  assert.equal(missingAssetPage.status, 404);
  assert.equal(await missingAssetPage.text(), "");
  for (const path of ["/private.env", "/assets/missing.js", "/assets/missing", "/assets/../private.env", "/assets/app.js.map"]) assert.equal((await fetch(url + path)).status, 404, path);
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
