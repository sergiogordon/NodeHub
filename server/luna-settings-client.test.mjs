import test from "node:test";
import assert from "node:assert/strict";
import { requestLunaSettings, lunaSettingsError } from "../src/lib/luna-settings.ts";
import { LUNA_TERMS } from "./support-ai-settings.mjs";
import { LicenseMessagingError } from "../src/lib/bff-client.ts";
const status = { revision: null, keyConfigured: false, enabled: false, pricingCurrent: true, accessVerifiedAt: null, consentAcceptedAt: null, usedRuns: 0, remainingRuns: 10, terms: LUNA_TERMS };
const reply = data => async () => Response.json({ version: 1, ok: true, data });

test("client submits credentials only in a same-origin no-store POST body and drops undeclared response properties", async () => {
  const secret = "sk-" + "synthetic-client-test-key";
  let captured;
  const command = { action: "save_key", revision: null, apiKey: secret };
  const value = await requestLunaSettings(command, undefined, async (url, options) => { captured = { url, options }; return reply({ ...status, apiKey: secret, terms: { ...LUNA_TERMS, injectedKey: secret } })(); });
  assert.equal(captured.url, "/api/settings/luna"); assert.equal(captured.options.method, "POST"); assert.equal(captured.options.credentials, "same-origin"); assert.equal(captured.options.cache, "no-store");
  assert.equal(captured.options.headers.authorization, undefined); assert.equal(JSON.parse(captured.options.body).apiKey, secret);
  assert.doesNotMatch(JSON.stringify(value), /synthetic-client|apiKey|injectedKey/);
});

test("malformed Settings results and session expiry cannot become saved status", async () => {
  for (const change of [{ enabled: "yes" }, { usedRuns: -1 }, { remainingRuns: 11 }, { revision: "forged" }, { keyConfigured: 1 }, { terms: { ...LUNA_TERMS, maxRuns: 100 } }, { consentAcceptedAt: "invalid" }]) await assert.rejects(requestLunaSettings(undefined, undefined, reply({ ...status, ...change })), { code: "LUNA_SETTINGS_RESULT_INVALID" });
  await assert.rejects(requestLunaSettings(undefined, undefined, async () => Response.json({ error: { code: "SIGN_IN_REQUIRED" } }, { status: 401 })), error => error.status === 401 && lunaSettingsError(error).includes("Reconnect"));
  const cancelled = new AbortController(); cancelled.abort();
  await assert.rejects(requestLunaSettings(undefined, cancelled.signal, () => assert.fail("Cancelled requests must not submit keys")));
});

test("an unknown model-check failure does not diagnose a bad key or echo provider details", async () => {
  await assert.rejects(requestLunaSettings({ action: "save_key", revision: null, apiKey: "sk-synthetic-only-client-key" }, undefined,
    async () => Response.json({ error: { code: "LUNA_ACCESS_CHECK_FAILED", message: "untrusted provider details" } }, { status: 502 })), error => {
      assert.ok(error instanceof LicenseMessagingError);
      assert.equal(lunaSettingsError(error), "NodeHub could not complete the OpenAI model check. Try again; if this continues, contact NodeHub support.");
      assert.doesNotMatch(lunaSettingsError(error), /Check your key|synthetic|untrusted/);
      return true;
    });
});

test('client accepts fifty-run policy and rejects inconsistent allowances',async()=>{
 const expanded={...status,usedRuns:10,remainingRuns:40,terms:{...LUNA_TERMS,maxRuns:50,totalReservationUsd:5}};
 assert.equal((await requestLunaSettings(undefined,undefined,reply(expanded))).remainingRuns,40);
 for(const patch of [{remainingRuns:50},{terms:{...expanded.terms,totalReservationUsd:1}},{terms:{...expanded.terms,maxRuns:500,totalReservationUsd:50}}])await assert.rejects(requestLunaSettings(undefined,undefined,reply({...expanded,...patch})),{code:'LUNA_SETTINGS_RESULT_INVALID'});
});
