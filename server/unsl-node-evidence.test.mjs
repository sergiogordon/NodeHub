import assert from "node:assert/strict";
import test from "node:test";
import { createUnslNodeEvidenceReader } from "./unsl-node-evidence.mjs";
import { verifiedNodeOwnership } from "./trial-plans.mjs";
import { mockUnslRpc } from "./fixtures/unsl-rpc.mjs";

const clock = Date.parse("2026-10-01T12:00:00Z");
const session = { tenantId: "acct_" + "a".repeat(32), subjectId: "synthetic-owner", walletAddress: "0x" + "a".repeat(40) };
const tenant = { accountId: session.tenantId, owner: { subjectId: session.subjectId, walletAddress: session.walletAddress } };
function setup(options = {}) {
  const mock = mockUnslRpc({ clock, ...options });
  const reader = createUnslNodeEvidenceReader({ enabled: true, rpcFetch: mock.fetch, resolveOwner: async () => tenant, now: () => clock });
  return { ...mock, reader };
}
test("UNSL reader defaults off and rejects unconfigured transport", async () => {
  assert.equal(await createUnslNodeEvidenceReader()(session), null);
  assert.throws(() => createUnslNodeEvidenceReader({ enabled: true }), /CONFIG_REQUIRED/);
});
test("UNSL fixed-block NFT ownership supplies a minimum when another chain fails", async () => {
  const f = setup({ bad: "ethereum-down" }); const evidence = await f.reader(session);
  assert.deepEqual(verifiedNodeOwnership(evidence, tenant.owner, clock), { minimum: 3, exact: null });
  assert.equal(evidence.chainCoverage[0].complete, true); assert.equal(evidence.chainCoverage[1].verified, false);
  assert.ok(f.calls.every(call => !call.options.headers.authorization && call.options.credentials === "omit" && call.options.redirect === "error"));
  assert.ok(f.calls.filter(call => ["eth_call", "eth_getCode"].includes(call.method)).every(call => call.params[1] === "0x100"));
  assert.ok(f.calls.filter(call => call.method === "eth_call" && /^(0x70a08231|0x2f745c59)/.test(call.params[0].data)).every(call => call.params[0].data.toLowerCase().includes(session.walletAddress.slice(2))));
  assert.deepEqual(new Set(f.calls.filter(call => call.method === "eth_call").map(call => call.params[0].data.slice(0, 10))), new Set(["0x70a08231", "0x2f745c59", "0x6352211e"]), "License counts are never read or filtered");
});
test("UNSL reader never sums independent chains into an exact bridge-adjusted total", async () => {
  const evidence = await setup({ counts: [2, 2] }).reader(session);
  assert.ok(evidence.chainCoverage.every(chain => chain.complete));
  assert.deepEqual(verifiedNodeOwnership(evidence, tenant.owner, clock), { minimum: 2, exact: null });
  assert.equal(evidence.coverageReason, "canonical_cross_chain_bridge_policy_required");
});
test("large UNSL scans are bounded to three verified NFTs without claiming full coverage", async () => {
  const f = setup({ counts: [1001, 0] }); const evidence = await f.reader(session);
  assert.equal(evidence.nodes.length, 3); assert.equal(evidence.chainCoverage[0].complete, false);
  assert.equal(f.calls.filter(call => call.method === "eth_call" && call.params[0].data.startsWith("0x2f745c59")).length, 3);
});
test("signed subject/wallet/tenant substitutions reject before any public RPC call", async () => {
  for (const patch of [{ tenantId: "other" }, { subjectId: "other" }, { walletAddress: "0x" + "b".repeat(40) }]) {
    const f = setup(); await assert.rejects(f.reader({ ...session, ...patch }), /OWNER_BINDING_MISMATCH/); assert.equal(f.calls.length, 0);
  }
});
for (const bad of ["all-down", "wrong-chain", "stale", "future", "reorg", "missing-contract", "foreign-owner", "duplicate-token", "rpc-error", "missing-row", "duplicate-response"]) test(`UNSL ${bad} cannot qualify or invent ownership`, async () => {
  const evidence = await setup({ bad, counts: [3, 3] }).reader(session);
  assert.deepEqual(verifiedNodeOwnership(evidence, tenant.owner, clock), { minimum: null, exact: null });
});
