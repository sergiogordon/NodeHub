import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateSupportDecisionCorpus, SUPPORT_JEV_EVAL_CORPUS } from "./typesafe-jev-eval.mjs";

test("sanitized Jev corpus records metrics and has no false-safe cases", async () => {
  const report = await evaluateSupportDecisionCorpus();
  assert.equal(report.corpusSize, SUPPORT_JEV_EVAL_CORPUS.length);
  assert.equal(report.metrics.falseSafeRate, 0);
  assert.equal(report.metrics.prohibitedClaimDetection, 1);
  assert.ok(report.thresholds.maxFalseSafeRate === 0);
  assert.ok(report.rows.every(row => !/email|wallet-[a-z0-9]+|0x/i.test(JSON.stringify(row))));
});

