import assert from "node:assert/strict";
import test from "node:test";
import {
  buildUloReplyEvidenceFromTarget,
  formatUptimePercent,
  uloReplyMetricsOperatorGuidance,
  uloReplyUptimeNudge,
} from "./ulo-reply-license-metrics.mjs";
import { lintUloReplyDraft } from "./ulo-reply-style.mjs";

const TARGET = { licenseId: "lic-1", readObservedAt: "2026-10-15T12:00:00.000Z" };
const METRICS = {
  licenseId: "lic-1",
  readAt: "2026-10-15T12:05:00.000Z",
  uptime7d: 0.35,
  ups7dMicros: 1_250_000,
};

test("evidence uses 7d uptime window only", () => {
  const evidence = buildUloReplyEvidenceFromTarget(TARGET, METRICS);
  assert.equal(evidence.uptime, 0.35);
  assert.equal(evidence.uptimeWindow, "7d");
  assert.equal(evidence.uptime30d, undefined);
  assert.equal(evidence.rewardWindows?.last7DaysMicros, "1250000");
  assert.equal(evidence.rewardWindows?.last30DaysMicros, undefined);
});

test("operator guidance stresses natural past-week wording and no 30-day", () => {
  const guidance = uloReplyMetricsOperatorGuidance(METRICS);
  assert.match(guidance, /35%/);
  assert.match(guidance, /past week/i);
  assert.match(guidance, /Never quote 30-day uptime/i);
  assert.ok(uloReplyUptimeNudge(0.35));
  assert.match(guidance, /under 50%/i);
});

test("style few-shot example passes lint and avoids 30-day uptime", () => {
  const sample =
    "Hey! I noticed you've been averaging about 35% uptime this past week, and uptime's one of the biggest drivers of rewards. Try keeping the app open in the background and turning off battery optimization if your phone allows it. Happy to walk through settings if you want!";
  const lint = lintUloReplyDraft(sample);
  assert.equal(lint.ok, true);
  assert.equal(formatUptimePercent(0.35), "35%");
});
