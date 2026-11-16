import assert from "node:assert/strict";
import test from "node:test";
import { licensePassReissueEnabledFromEnv } from "./license-pass-reissue.mjs";

test("reissue flag is off unless exactly the string 1", () => {
  assert.equal(licensePassReissueEnabledFromEnv(), false);
  for (const value of [null, "0", "true", "yes", " 1", 1, true]) {
    assert.equal(licensePassReissueEnabledFromEnv({ NODEHUB_LICENSE_PASS_REISSUE_ENABLED: value }), false);
  }
  assert.equal(licensePassReissueEnabledFromEnv({ NODEHUB_LICENSE_PASS_REISSUE_ENABLED: "1" }), true);
});

test("resume attribution checks dispatch time, terms and lease duration", async () => {
  const { attributeIssuedLeaseReadback } = await import("./license-pass-provider.mjs");
  const terms = { sharePercentage: 45, minUptimePercentage: 30, durationMonths: 2 };
  const value = { licenseId: "synthetic-license", leaseCode: "synthetic-code", startAt: "2026-01-15T00:00:00.000Z", endAt: "2026-03-15T00:00:00.000Z", sharePercentage: 45, minUptimePercentage: 30 };
  const inputs = { value, licenseId: "synthetic-license", terms, createDispatchedAt: "2026-01-15T00:00:00.000Z" };
  assert.equal(attributeIssuedLeaseReadback(inputs).startAt, value.startAt);
  assert.throws(() => attributeIssuedLeaseReadback({ ...inputs, createDispatchedAt: "2026-01-15T00:00:06.000Z" }));
  assert.throws(() => attributeIssuedLeaseReadback({ ...inputs, value: { ...value, sharePercentage: 44 } }));
  assert.throws(() => attributeIssuedLeaseReadback({ ...inputs, value: { ...value, endAt: "2026-04-15T00:00:00.000Z" } }));
  assert.throws(() => attributeIssuedLeaseReadback({ ...inputs, createDispatchedAt: null }));
});

test("reissue end confirmation needs two null reads, owned explicit false and elapsed time", async () => {
  const { confirmReissueEndReadback } = await import("./license-pass-reissue.mjs");
  let time = 100000, reads = 0, waits = 0;
  const inputs = {
    licenseId: "synthetic-license", ownerWalletAddress: "synthetic-owner", now: () => time,
    readLease: async () => { reads++; return null; },
    readOwnedRow: async () => ({ id: "synthetic-license", ownerWalletAddress: "SYNTHETIC-OWNER", isBound: false, isLeased: false, leaseState: "not_leased", leaseTo: "2026-01-01T00:00:00.000Z" }),
    sleep: async ms => { waits++; time += ms; },
  };
  assert.equal(await confirmReissueEndReadback(inputs), true);
  assert.equal(reads, 2);
  assert.equal(waits, 1);
  assert.equal(await confirmReissueEndReadback({ ...inputs, readLease: async () => undefined }), false);
  assert.equal(await confirmReissueEndReadback({ ...inputs, readOwnedRow: async () => ({ id: "synthetic-license", ownerWalletAddress: "synthetic-owner", isLeased: false }) }), false);
  assert.equal(await confirmReissueEndReadback({ ...inputs, readOwnedRow: async () => ({ id: "synthetic-license", ownerWalletAddress: "other", isLeased: false, isBound: false }) }), false);
  assert.equal(await confirmReissueEndReadback({ ...inputs, sleep: async () => {} }), false);
  assert.equal(await confirmReissueEndReadback({ ...inputs, delayMs: 29999 }), false);
  let count = 0;
  assert.equal(await confirmReissueEndReadback({ ...inputs, readLease: async () => ++count === 1 ? null : {} }), false);
  assert.equal(await confirmReissueEndReadback({ ...inputs, readLease: async () => { throw new Error("synthetic"); } }), false);
});

function orchestrationFixture({ phase = null, createOutcome = "ok", confirmEnd = true } = {}) {
  let clock = Date.parse("2026-01-15T00:00:00.000Z"), endCalls = 0, createCalls = 0, settled = 0, reads = 0;
  const old = { leaseCode: "synthetic-old" };
  const newLease = { leaseCode: "synthetic-new", licenseId: "synthetic-license", startAt: "2026-01-15T00:00:00.000Z", endAt: "2026-03-15T00:00:00.000Z", sharePercentage: 45, minUptimePercentage: 30 };
  let hold = phase ? { state: "reissuing", phase, oldAllocationId: "reservation-old", createDispatchedAt: new Date(clock).toISOString() } : null;
  const store = {
    readReissueHold: async () => hold && { ...hold },
    acquireReissueHold: async () => { hold = { state: "reissuing", phase: "acquired", oldAllocationId: "reservation-old" }; return { acquired: true }; },
    dispatchReissueEnd: async () => { hold.phase = "end_dispatched"; return true; },
    quarantineReissueEnd: async () => { hold.state = "quarantined_uncertain_create"; return true; },
    confirmReissueEnd: async () => { hold.phase = "end_confirmed"; return true; },
    dispatchReissueCreate: async () => { hold.phase = "create_dispatched"; hold.createDispatchedAt = new Date(clock).toISOString(); return true; },
    recordReissueCreateFacts: async () => true,
    quarantineReissueCreate: async ({ outcome }) => { hold.state = "quarantined_uncertain_create"; hold.quarantineReason = outcome; return true; },
    settleReissueCreate: async () => { settled++; hold.state = "assigned"; return true; },
  };
  const args = { env: { NODEHUB_LICENSE_PASS_REISSUE_ENABLED: "1" }, store, tenantId: "tenant", entryId: "entry", reservationId: "reservation-old", reissueId: "id", lockOwner: "owner",
    licenseId: "synthetic-license", ownerWalletAddress: "synthetic-owner", reservation: old, allocation: {},
    terms: { sharePercentage: 45, minUptimePercentage: 30, durationMonths: 2 }, now: () => clock,
    sleep: async ms => { clock += ms; }, newReservationId: () => "reservation-new",
    readLease: async () => { reads++; if (hold?.phase === "acquired") return old; if (hold?.phase === "create_dispatched") return newLease; return confirmEnd ? null : {}; },
    readOwnedRow: async () => ({ id: "synthetic-license", ownerWalletAddress: "synthetic-owner", isLeased: false, isBound: false, leaseState: "not_leased", leaseTo: "2026-01-01T00:00:00.000Z" }),
    endLease: async () => { endCalls++; }, issue: async ({ onCreateFacts }) => { createCalls++; await onCreateFacts({ createOutcome }); return { code: newLease.leaseCode, ...newLease, createOutcome }; },
  };
  return { args, state: () => ({ hold, endCalls, createCalls, settled, reads }) };
}

test("reissue orchestration fails closed and never delivers an uncertain create", async () => {
  const { runReissue } = await import("./license-pass-reissue.mjs");
  const off = orchestrationFixture();
  assert.equal((await runReissue({ ...off.args, env: {} })).status, "refused");
  assert.equal(off.state().endCalls, 0);
  const uncertain = orchestrationFixture({ createOutcome: "unknown" });
  assert.equal((await runReissue(uncertain.args)).status, "unknown_retry");
  assert.equal(uncertain.state().hold.quarantineReason, "unknown");
  assert.equal(uncertain.state().settled, 0);
  const refused = orchestrationFixture();
  refused.args.issue = async () => { const error = new Error("synthetic"); error.createOutcome = "refused"; throw error; };
  assert.equal((await runReissue(refused.args)).status, "unknown_retry");
  assert.equal(refused.state().hold.quarantineReason, "refused");
  assert.equal(refused.state().settled, 0);
  const precreate = orchestrationFixture();
  precreate.args.issue = async () => { const error = new Error("synthetic"); error.code = "LICENSE_PASS_PRECREATE_GUARD_FAILED"; throw error; };
  assert.equal((await runReissue(precreate.args)).status, "unknown_retry");
  assert.equal(precreate.state().hold.quarantineReason, "refused");
  const unconfirmed = orchestrationFixture({ confirmEnd: false });
  assert.equal((await runReissue(unconfirmed.args)).status, "unknown_retry");
  assert.equal(unconfirmed.state().createCalls, 0);
  assert.equal(unconfirmed.state().hold.state, "quarantined_uncertain_create");
});

test("reissue orchestration resumes phases without repeating provider writes", async () => {
  const { runReissue } = await import("./license-pass-reissue.mjs");
  for (const phase of [null, "acquired", "end_dispatched", "end_confirmed", "create_dispatched"]) {
    const fixture = orchestrationFixture({ phase });
    const result = await runReissue(fixture.args);
    assert.equal(result.status, "reissued", String(phase));
    assert.equal(result.delivery, "pending_owner_approval");
    assert.equal(JSON.stringify(result).includes("synthetic-new"), false);
    assert.equal(fixture.state().endCalls, phase === null || phase === "acquired" ? 1 : 0);
    assert.equal(fixture.state().createCalls, phase === "create_dispatched" ? 0 : 1);
  }
});
