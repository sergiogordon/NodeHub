import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const bundle = await build({ entryPoints: [fileURLToPath(new URL("../src/lib/public-entry.ts", import.meta.url))], bundle: true, write: false, platform: "node", format: "esm" });
const { isWorkspaceHash, isDemoSession, publicRouteForPathname } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);

test("public anchors stay public and existing workspace deep links remain intact", () => {
  for (const hash of ["", "#", "#product", "#features", "#demo", "#pricing"]) assert.equal(isWorkspaceHash(hash), false, hash);
  for (const hash of ["#/", "#/overview", "#/licenses?query=test", "#/insights/network", "#/messages", "#/settings"]) assert.equal(isWorkspaceHash(hash), true, hash);
});

test("demo entry requires a verified authenticated synthetic session", () => {
  assert.equal(isDemoSession({ authenticated: true, demo: true, source: "synthetic-fixture" }), true);
  for (const session of [
    { authenticated: false, demo: true, source: "synthetic-fixture" },
    { authenticated: true, demo: false, source: "unetwork" },
    { authenticated: true, demo: true, source: "unetwork" },
    { authenticated: true, source: "synthetic-fixture" },
  ]) assert.equal(isDemoSession(session), false);
});

test("public routes have explicit legal pages and a branded 404 fallback", () => {
  assert.equal(publicRouteForPathname("/"), "home");
  assert.equal(publicRouteForPathname("/index.html"), "home");
  assert.equal(publicRouteForPathname("/privacy"), "privacy");
  assert.equal(publicRouteForPathname("/privacy/"), "privacy");
  assert.equal(publicRouteForPathname("/terms"), "terms");
  assert.equal(publicRouteForPathname("/unknown"), "not-found");
});

test("the client route set matches the paths the server actually serves", () => {
  // Both servers answer these exact paths with the entry document and every
  // other extensionless path with a 404, so the client must not normalize a
  // 404 path into a page that then self-canonicalizes.
  for (const path of ["/privacy//", "/terms//", "///", "//", "/privacy/extra", "/Privacy", "/terms.html"]) {
    assert.equal(publicRouteForPathname(path), "not-found", path);
  }
  for (const path of ["", "/index.html"]) assert.equal(publicRouteForPathname(path), "home", path);
});
