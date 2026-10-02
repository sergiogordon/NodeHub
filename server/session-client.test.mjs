import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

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
