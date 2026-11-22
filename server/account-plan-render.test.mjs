import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { build } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const bundle = await build({ entryPoints: [fileURLToPath(new URL("../src/components/account-plan-summary.tsx", import.meta.url))], bundle: true, write: false, platform: "node", format: "cjs", jsx: "automatic", external: ["react", "react/jsx-runtime"] });
const compiled = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const render = session => renderToStaticMarkup(createElement(compiled.exports.AccountPlanSummary, { session }));
const session = { authenticated: true, planId: "trial", subscriptionStatus: "trialing", walletAddress: `0x${"a".repeat(40)}`, accountId: "acct_test", organizationId: "org_test", entitlements: { planLabel: "Trial", recommendedFor: null, monthlyPrice: null, requiresActiveSubscription: true, usage: { period: "2026-09", monthlyMessageAssist: 99 }, limits: { monthlyAiRuns: 100, monthlyMessageAssist: 100 } } };

test("account plan displays bounded allowance and never invents an upgrade action", () => {
  const html = render(session);
  assert.match(html, /1 check remaining/);
  assert.match(html, /99 of 100/);
  assert.match(html, /Account identifiers/);
  assert.doesNotMatch(html, /<button|Subscription access is unavailable/);
});
test("account plan distinguishes missing values, unlimited plans, exhausted and inactive subscriptions", () => {
  assert.match(render({ ...session, entitlements: undefined }), /Plan unavailable/);
  assert.doesNotMatch(render({ ...session, entitlements: undefined }), /no monthly cap/);
  assert.match(render({ ...session, subscriptionStatus: "unpaid" }), /Subscription access is unavailable/);
  assert.match(render({ ...session, entitlements: { ...session.entitlements, usage: { ...session.entitlements.usage, monthlyMessageAssist: 100 } } }), /Monthly draft allowance reached/);
  assert.match(render({ ...session, planId: "pilot", entitlements: { ...session.entitlements, limits: { monthlyMessageAssist: null } } }), /no monthly cap/);
  assert.match(render({ ...session, demo: true }), /These are demo values, not a real plan or usage/);
  assert.doesNotMatch(render({ ...session, demo: true }), /acct_test|99 of 100/);
});

test("account plan omits or explains absent plan facts instead of printing Not specified", () => {
  const html = render({ ...session, entitlements: { ...session.entitlements, recommendedFor: null, limits: { ...session.entitlements.limits, monthlyAiRuns: null } } });
  assert.doesNotMatch(html, /Not specified|Recommended for/);
  assert.match(html, /No AI run allowance on this plan/);
  assert.match(render({ ...session, entitlements: { ...session.entitlements, recommendedFor: "Small fleets" } }), /Recommended for/);
});

test("Free account status uses the server-provided subscription requirement", () => {
  const html = render({
    ...session,
    planId: "free",
    subscriptionStatus: "not_configured",
    entitlements: {
      ...session.entitlements,
      planId: "free",
      planLabel: "Free",
      recommendedFor: "1–2 nodes",
      monthlyPrice: { currency: "USD", unitAmount: 0, interval: "month" },
      requiresActiveSubscription: false,
      limits: { ...session.entitlements.limits, monthlyAiRuns: 10, monthlyMessageAssist: null },
    },
  });
  assert.match(html, /Free/);
  assert.match(html, /1–2 nodes/);
  assert.match(html, /AI runs this month/);
  assert.match(html, /10 included · usage unavailable/);
  assert.doesNotMatch(html, /Subscription access is unavailable/);
});
