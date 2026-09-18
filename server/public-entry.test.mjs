import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

const bundle = await build({ entryPoints: [new URL("../src/lib/public-entry.ts", import.meta.url).pathname], bundle: true, write: false, platform: "node", format: "esm" });
const { isWorkspaceHash, isDemoSession } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);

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
