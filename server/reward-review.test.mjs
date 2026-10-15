import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRewardSupportDraft,
  classifyRewardRecord,
  dueCentralScheduleSlot,
  dueUloReplyPollSlot,
  missedRewardDates,
  microsToUsdExact,
  nextCentralSchedule,
  previousUtcDay,
  rewardEvidenceCsv,
  rewardReviewDateWindow,
  validateAutomationPreferences,
  parseRewardCaseUpdate,
  parseRewardDraftRequest,
} from "./reward-review.mjs";

const settings = { uptimeThresholdBasisPoints: 9000, rewardThresholdMicros: "10000", reportingDate: "2026-09-22" };
const verified = { semanticsVerified: true };

test("reward thresholds use strict comparisons and exact micro-units", () => {
  assert.equal(classifyRewardRecord({ date: settings.reportingDate, uptime: 0.9, sumMicros: "0" }, settings, verified).state, "does_not_qualify");
  assert.equal(classifyRewardRecord({ date: settings.reportingDate, uptime: 0.901, sumMicros: "10000" }, settings, verified).state, "does_not_qualify");
  const subCent = classifyRewardRecord({ date: settings.reportingDate, uptime: 0.9001, sumMicros: "9000" }, settings, verified);
  assert.equal(subCent.state, "qualifies");
  assert.equal(subCent.amountMicros, "9000");
  assert.equal(microsToUsdExact(subCent.amountMicros), "0.009000");
  assert.equal(classifyRewardRecord({ date: settings.reportingDate, uptime: 0.9001, sumMicros: "9999" }, settings, verified).state, "qualifies");
  assert.equal(classifyRewardRecord({ date: settings.reportingDate, uptime: 0.9001, sumMicros: "10000" }, settings, verified).state, "does_not_qualify");
});

test("missing, malformed, mismatched, and unverified daily records stay not evaluated", () => {
  assert.equal(classifyRewardRecord(null, settings, verified).state, "not_evaluated");
  assert.equal(classifyRewardRecord({ date: "2026-09-21", uptime: 0.99, sumMicros: "0" }, settings, verified).reason, "DAILY_DATE_MISMATCH");
  assert.equal(classifyRewardRecord({ date: settings.reportingDate, uptime: null, sumMicros: "0" }, settings, verified).state, "not_evaluated");
  assert.equal(classifyRewardRecord({ date: settings.reportingDate, uptime: 0.99, sumMicros: "unknown" }, settings, verified).state, "not_evaluated");
  assert.equal(classifyRewardRecord({ date: settings.reportingDate, uptime: 0.99, sumMicros: "0" }, settings).state, "not_evaluated");
});

test("UTC windows, previous-day selection, and bounded sign-in catch-up are stable", () => {
  assert.equal(previousUtcDay("2026-09-23T00:01:00.000Z"), "2026-09-22");
  assert.deepEqual(rewardReviewDateWindow("2026-09-22"), ["2026-09-19", "2026-09-20", "2026-09-21", "2026-09-22"]);
  assert.deepEqual(missedRewardDates("2026-09-23T13:05:00.000Z", 7), [
    "2026-09-16", "2026-09-17", "2026-09-18", "2026-09-19", "2026-09-20", "2026-09-21", "2026-09-22",
  ]);
  assert.throws(() => missedRewardDates(Date.now(), 8), { code: "REWARD_REVIEW_CATCHUP_RANGE_INVALID" });
});

test("Central schedules remain 8 AM and 8 PM across daylight-saving changes", () => {
  assert.equal(nextCentralSchedule("2026-03-08T12:00:00.000Z", 8), "2026-03-08T13:00:00.000Z");
  assert.equal(nextCentralSchedule("2026-11-01T12:00:00.000Z", 8), "2026-11-01T14:00:00.000Z");
  assert.equal(nextCentralSchedule("2026-11-01T19:00:00.000Z", 20), "2026-11-02T02:00:00.000Z");
  const slot = dueCentralScheduleSlot("2026-09-23T13:45:00.000Z");
  assert.equal(slot.rewardScheduleKey, "daily-reward:2026-09-23");
  assert.equal(slot.messageScheduleKey, "messages:2026-09-23:08");
  assert.equal(dueCentralScheduleSlot("2026-09-23T13:50:00.000Z").rewardScheduleKey, "daily-reward:2026-09-23");
  assert.equal(dueCentralScheduleSlot("2026-09-23T15:00:00.000Z"), null);
});

test("ULO reply poll slot is due on every cron tick outside reward hours", () => {
  assert.equal(dueCentralScheduleSlot("2026-09-23T15:00:00.000Z"), null);
  const slot = dueUloReplyPollSlot("2026-09-23T15:00:00.000Z");
  assert.ok(slot?.uloReplyScheduleKey?.startsWith("ulo-reply:"));
  assert.equal(dueUloReplyPollSlot("2026-09-23T13:45:00.000Z").localDate, "2026-09-23");
});

test("support copy and evidence export retain exact values, basis, and CSV escaping", () => {
  const draft = buildRewardSupportDraft({ reportingDate: "2026-09-22", observedAt: "2026-09-23T13:00:00.000Z", caseCount: 2, settings });
  assert.equal(draft.recipient, "support@unetwork.io");
  assert.match(draft.subject, /2026-09-22/);
  assert.match(draft.body, /uptime above 90%/);
  assert.match(draft.body, /below \$0\.01/);
  assert.match(draft.body, /These amounts may still update/);
  const csv = rewardEvidenceCsv([{
    alias: 'alpha,"node', licenseId: "license_1", reportingDate: "2026-09-22", uptime: 0.901,
    ownerRewardMicros: "9000", uptimeThresholdBasisPoints: 9000, rewardThresholdMicros: "10000",
    firstOccurrence: "2026-09-22", latestOccurrence: "2026-09-22", observedAt: "2026-09-23T13:00:00.000Z", state: "qualifies",
  }]);
  assert.match(csv, /uptime_threshold_percent,owner_earnings_threshold_usd/);
  assert.match(csv, /"alpha,""node"/);
  assert.match(csv, /0\.009000,9000,90\.00,0\.010000/);
});

test("preference and draft API validators reject malformed writes", () => {
  assert.deepEqual(validateAutomationPreferences({ rewardReviewEnabled: false, messageTriageEnabled: true }), {
    rewardReviewEnabled: false, messageTriageEnabled: true, uloReplyEnabled: false, uloReplyPaused: false,
    grokBroadcastEnabled: false, grokBroadcastPaused: false,
    uptimeThresholdBasisPoints: 9000, rewardThresholdMicros: "10000",
  });
  assert.throws(() => validateAutomationPreferences({ rewardReviewEnabled: true, messageTriageEnabled: false, uptimeThresholdBasisPoints: 10001 }), { code: "REWARD_REVIEW_THRESHOLDS_INVALID" });
  assert.throws(() => parseRewardCaseUpdate({ state: "open" }), { code: "REWARD_REVIEW_CASE_STATE_INVALID" });
  assert.deepEqual(parseRewardDraftRequest({ action: "regenerate", draftId: "draft-123" }), { action: "regenerate", draftId: "draft-123", caseIds: [] });
  assert.throws(() => parseRewardDraftRequest({ action: "follow_up" }), { code: "REWARD_REVIEW_DRAFT_REQUEST_INVALID" });
  assert.throws(() => parseRewardDraftRequest({ action: "generate", caseIds: ["valid", 17] }), { code: "REWARD_REVIEW_DRAFT_REQUEST_INVALID" });
});
