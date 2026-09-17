import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createLiveData } from "./live-data.mjs";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/authenticated-reads.redacted.json", import.meta.url)));
// Same synthetic subject the fixture harness uses for this file in bff.mjs.
const session = { subjectId: "fixture-uno-user-1", walletAddress: "fixture-owner", accessToken: "test-access" };

function liveWith({ allocations = fixture.rewards.allocations, withdrawals = fixture.rewards.withdrawals } = {}) {
  return createLiveData({
    sessions: { requireSession: async () => session },
    request: async path => {
      if (path.endsWith("rewards_get_allocations")) return allocations;
      if (path.endsWith("rewards_get_withdrawals")) return withdrawals;
      throw new Error(`unexpected upstream read ${path}`);
    },
  });
}

test("the captured rewards fixture carries the synthetic owner id on every row", () => {
  for (const row of [...fixture.rewards.allocations, ...fixture.rewards.withdrawals]) {
    assert.equal(row.userId, session.subjectId);
  }
});

test("captured rewards rows pass the live read for the matching session subject", async () => {
  const withdrawals = await liveWith().load("/api/rewards/withdrawals", {});
  assert.equal(withdrawals.state, "ok");
  assert.equal(withdrawals.data.withdrawals.length, 1);
  assert.doesNotMatch(JSON.stringify(withdrawals), /fixture-uno-user-1|fixture-external-1/);

  const allocations = await liveWith().load("/api/rewards/allocations", {});
  assert.equal(allocations.state, "ok");
  assert.equal(allocations.data.allocations.length, 1);
  assert.doesNotMatch(JSON.stringify(allocations), /fixture-uno-user-1/);
});

test("a foreign or missing rewards owner id fails closed with 401", async () => {
  const foreign = {
    allocations: fixture.rewards.allocations.map(row => ({ ...row, userId: "fixture-other-user" })),
    withdrawals: fixture.rewards.withdrawals.map(row => ({ ...row, userId: "fixture-other-user" })),
  };
  const missing = {
    allocations: fixture.rewards.allocations.map(({ userId: _omitted, ...row }) => row),
    withdrawals: fixture.rewards.withdrawals.map(({ userId: _omitted, ...row }) => row),
  };
  for (const route of ["/api/rewards/allocations", "/api/rewards/withdrawals"]) {
    // A type-valid foreign owner passes the schema and is rejected by the live
    // comparison; a row without the owner id is rejected by the schema first.
    await assert.rejects(liveWith(foreign).load(route, {}), { code: "UPSTREAM_SUBJECT_MISMATCH", status: 401 });
    const degraded = await liveWith(missing).load(route, {});
    assert.equal(degraded.state, "unavailable");
    assert.equal(degraded.data, null);
    assert.equal(degraded.sources[0].state, "error");
    assert.equal(degraded.sources[0].code, "PROVIDER_SCHEMA_INVALID");
  }
});
