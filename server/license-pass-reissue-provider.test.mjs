import assert from "node:assert/strict";
import test from "node:test";
import { bindReissueProvider } from "./license-pass-reissue-provider.mjs";

function fixture() {
  const writes = [], phases = [], reads = [];
  let existing = false, owns = true;
  const env = { NODEHUB_LICENSE_PASS_REISSUE_ENABLED: "1", NODEHUB_LICENSE_PASS_REVOKE_ENABLED: "1", NODEHUB_LICENSE_PASS_OPERATOR_REVOKE_ENABLED: "1", NODEHUB_LICENSE_PASS_ISSUING: "1", UNETWORK_LIVE_MUTATIONS: "1" };
  const now = Date.parse("2026-01-15T00:00:00.000Z");
  const provider = bindReissueProvider({ env, tenantId: "tenant", licenseId: "synthetic-license", ownerSubjectId: "synthetic-owner", ownerWalletAddress: "synthetic-wallet",
    terms: { sharePercentage: 45, minUptimePercentage: 30, durationMonths: 2, marketplaceOn: false }, now: () => now,
    getSession: async () => ({ tenantId: "tenant", subjectId: "synthetic-owner", walletAddress: "synthetic-wallet", accessToken: "synthetic" }),
    readOwnedLicenses: async () => [{ id: "synthetic-license", ownerWalletAddress: "synthetic-wallet", flagged: false, inTransit: false, isLeased: false, isBound: false, leaseState: "not_leased" }],
    readLeaseCode: async (_session, _id, options) => { reads.push(options); return existing ? { licenseId: "synthetic-license", leaseCode: "synthetic-code", startAt: "2026-01-15T00:00:00.000Z", endAt: "2026-03-15T00:00:00.000Z", sharePercentage: 45, minUptimePercentage: 30 } : null; },
    ownsMutationLock: async phase => { phases.push(phase); return owns; },
    request: async path => { writes.push(path); if (path.endsWith("licenses_create_license_lease")) existing = true; return true; },
  });
  return { provider, env, writes, phases, reads, lock: value => { owns = value; }, existing: value => { existing = value; } };
}

test("provider binding uses hardened create and fences every write", async () => {
  const f = fixture(), facts = [];
  const result = await f.provider.issue({ onCreateFacts: async row => { facts.push(row); } });
  assert.equal(result.createOutcome, "ok");
  assert.equal(f.writes.length, 2);
  assert.deepEqual(f.phases, ["create_dispatched", "create_dispatched"]);
  assert.equal(f.reads.length, 2);
  assert.ok(f.reads.every(row => row.requireJsonBody && row.requireLiteralNull));
  assert.equal(facts.at(-1).createOutcome, "ok");
});

test("provider binding refuses writes when flag, lock, or pre-create proof fails", async () => {
  const disabled = fixture(); disabled.env.NODEHUB_LICENSE_PASS_REISSUE_ENABLED = "0";
  await assert.rejects(disabled.provider.endLease());
  await assert.rejects(disabled.provider.issue({ onCreateFacts: async () => {} }));
  assert.equal(disabled.writes.length, 0);
  for (const flag of ["NODEHUB_LICENSE_PASS_REVOKE_ENABLED", "NODEHUB_LICENSE_PASS_OPERATOR_REVOKE_ENABLED", "NODEHUB_LICENSE_PASS_ISSUING", "UNETWORK_LIVE_MUTATIONS"]) {
    const gated = fixture(); gated.env[flag] = "0";
    await assert.rejects(gated.provider.endLease());
    assert.equal(gated.writes.length, 0);
  }
  const frozen = fixture(); frozen.env.NODEHUB_LICENSE_PASS_WRITES_FROZEN = "1";
  await assert.rejects(frozen.provider.endLease());
  assert.equal(frozen.writes.length, 0);
  const locked = fixture(); locked.lock(false);
  await assert.rejects(locked.provider.endLease());
  await assert.rejects(locked.provider.issue({ onCreateFacts: async () => {} }));
  assert.equal(locked.writes.length, 0);
  const occupied = fixture(); occupied.existing(true);
  await assert.rejects(occupied.provider.issue({ onCreateFacts: async () => {} }));
  assert.equal(occupied.writes.length, 0);
});
