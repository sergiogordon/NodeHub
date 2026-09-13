import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { PUBLIC_CANARY_ROUTES, runPublicCanary } from "./public-canary.mjs";

const bridgeFixture = JSON.parse(readFileSync(fileURLToPath(new URL("./fixtures/bridge-config.redacted.json", import.meta.url)), "utf8"));
const kycFixture = JSON.parse(readFileSync(fileURLToPath(new URL("./fixtures/kyc-countries.redacted.json", import.meta.url)), "utf8"));

describe("public live canary", () => {
  it("covers only the two enabled public routes", async () => {
    const calls = [];
    const results = await runPublicCanary({
      fetchImpl: async (url, options) => {
        calls.push({ url: String(url), options });
        return String(url).includes("kyc_countries")
          ? new Response(JSON.stringify(kycFixture), { status: 200 })
          : new Response(JSON.stringify(bridgeFixture), { status: 200 });
      },
    });

    assert.deepEqual(results, PUBLIC_CANARY_ROUTES.map((routeId) => ({ routeId, status: 200, schema: "ok" })));
    assert.deepEqual(calls.map(({ url }) => url), [
      "https://api.unityedge.io/functions/v1/kyc_countries",
      "https://unityedge.io/api/v1/bridge/config",
    ]);
  });

  it("does not attach an authorization header", async () => {
    const calls = [];
    await runPublicCanary({
      fetchImpl: async (url, options) => {
        calls.push({ url: String(url), options });
        return String(url).includes("kyc_countries")
          ? new Response(JSON.stringify(kycFixture), { status: 200 })
          : new Response(JSON.stringify(bridgeFixture), { status: 200 });
      },
    });

    assert.equal(calls.every(({ options }) => options.headers.authorization === undefined), true);
  });
});
