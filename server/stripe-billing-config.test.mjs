import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const config = JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, ""));

test("the production Worker config keeps Stripe billing and both live acknowledgments disabled", () => {
  const vars = config.env.production.vars;
  assert.equal(vars.STRIPE_BILLING_MODE, "disabled");
  assert.equal(vars.STRIPE_LIVE_SETUP_VERIFIED, "0");
  assert.equal(vars.STRIPE_LIVE_BILLING_ACCEPTED, "0");
  assert.equal(vars.STRIPE_SECRET_KEY, undefined);
  assert.equal(vars.STRIPE_WEBHOOK_SECRET, undefined);
});

test("production observability persists sampled logs, redacts query strings, and enables Issues", () => {
  const observability = config.env.production.observability;
  assert.equal(observability.enabled, true);
  assert.equal(observability.head_sampling_rate, 1);
  assert.equal(observability.redact_query_string, true);
  assert.deepEqual(observability.issues, { enabled: true });
  assert.deepEqual(observability.logs, {
    enabled: true,
    persist: true,
    invocation_logs: true,
    head_sampling_rate: 1,
  });
  assert.equal(observability.logs.destinations, undefined);
});
