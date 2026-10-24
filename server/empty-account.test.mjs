import assert from "node:assert/strict";
import { test } from "node:test";
import { assertFleetSummary, assertWithdrawalsSummary, assertLicenseIds } from "./schemas.mjs";

test("license identity rows allow captured null aliases and unknown attestation only", () => {
  const row = { id: "owned-license", alias: null, isBound: true, isLeased: true, attested: null };
  assert.deepEqual(assertLicenseIds([row]), [row]);
  for (const changed of [{ ...row, id: null }, { ...row, alias: 42 }, { ...row, isBound: null }, { ...row, isLeased: "true" }, { ...row, attested: "false" }]) assert.throws(() => assertLicenseIds([changed]));
});

test("captured empty-account summaries preserve unavailable uptime and last withdrawal", () => {
  const fleet = { totalLicenses: 0, leasedLicenses: 0, availableToLease: 0, leased24h: 0, boundLicenses: 0, leasedNotBonded: 0, flaggedLicenses: 0, ups24hMicros: 0, ups7dMicros: 0, ups30dMicros: 0, avgUptime: null, bestUptime: null, worstUptime: null };
  const withdrawals = { totalWithdrawnMicros: 0, withdrawalCount: 0, avgWithdrawalMicros: 0, pendingMicros: 0, pendingCount: 0, lastWithdrawalAt: null, lastWithdrawalMicros: null };
  assert.equal(assertFleetSummary([fleet])[0].avgUptime, null);
  assert.equal(assertWithdrawalsSummary([withdrawals])[0].lastWithdrawalMicros, null);
  assert.equal(assertFleetSummary([{ ...fleet, avgUptime: "0" }])[0].avgUptime, "0");
  assert.equal(assertWithdrawalsSummary([{ ...withdrawals, lastWithdrawalMicros: "0" }])[0].lastWithdrawalMicros, "0");
  for (const value of [undefined, -1, 1.01, NaN, "1.5"]) assert.throws(() => assertFleetSummary([{ ...fleet, avgUptime: value }]));
  for (const value of [undefined, 0.5, NaN, "1.5"]) assert.throws(() => assertWithdrawalsSummary([{ ...withdrawals, lastWithdrawalMicros: value }]));
});
