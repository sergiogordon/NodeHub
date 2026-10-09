import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { build } from "esbuild";

const bundle = await build({ entryPoints: [fileURLToPath(new URL("../src/lib/session.ts", import.meta.url))], bundle: true, write: false, platform: "node", format: "cjs" });
const compiled = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const { getAccountSession } = compiled.exports;

test("session transport failures are not misrepresented as confirmed sign-out", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => Response.json({ error: { code: "TEMPORARILY_UNAVAILABLE" } }, { status: 503 });
    await assert.rejects(getAccountSession(), { code: "AUTH_INVALID_RESPONSE" });
    globalThis.fetch = async () => Response.json({ data: {} });
    await assert.rejects(getAccountSession(), { code: "AUTH_INVALID_RESPONSE" });
    globalThis.fetch = async () => Response.json({}, { status: 401 });
    assert.equal((await getAccountSession()).authenticated, false);
  } finally { globalThis.fetch = original; }
});

test("knowledge availability accepts only booleans and older production sessions remain compatible", async () => {
  const original = globalThis.fetch;
  const session = { authenticated: true, source: "unetwork", walletAddress: `0x${"1".repeat(40)}`, chainId: 1, expiresAt: null, lunaSettingsAvailable: false };
  try {
    for (const supportKnowledgeAvailable of [true, false]) {
      globalThis.fetch = async () => Response.json({ data: { ...session, supportKnowledgeAvailable } });
      assert.equal((await getAccountSession()).supportKnowledgeAvailable, supportKnowledgeAvailable);
    }
    for (const supportKnowledgeAvailable of [null, 1, "true", {}, []]) {
      globalThis.fetch = async () => Response.json({ data: { ...session, supportKnowledgeAvailable } });
      await assert.rejects(getAccountSession(), { code: "AUTH_INVALID_RESPONSE" });
    }
    globalThis.fetch = async () => Response.json({ data: session });
    assert.equal((await getAccountSession()).supportKnowledgeAvailable, undefined);
  } finally { globalThis.fetch = original; }
});
