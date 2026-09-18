import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LICENSE_GROUP_MEMBERSHIP_COMMAND,
  LICENSE_GROUP_READ_SOURCE,
  LICENSE_GROUP_ROUTES,
  LICENSE_GROUP_WRITE_APPROVED,
  MAX_GROUP_MEMBERSHIP_LICENSES,
  assertOwnedLicenseIds,
  createLicenseGroupCommands,
  evaluateGroupMembershipWrite,
  licenseGroupWriteGate,
  normalizeGroupId,
  normalizeLicenseGroup,
  normalizeMembershipLicenseIds,
  projectLicenseGroups,
} from "./license-groups.mjs";

test("the group write is source-controlled off and an environment flag cannot enable it", () => {
  assert.equal(LICENSE_GROUP_WRITE_APPROVED, false);
  assert.equal(LICENSE_GROUP_MEMBERSHIP_COMMAND.liveAccepted, false);
  assert.deepEqual([...LICENSE_GROUP_MEMBERSHIP_COMMAND.bodyKeys], ["groupId", "licenseIds"]);
  assert.equal(LICENSE_GROUP_MEMBERSHIP_COMMAND.confirmationRequired, true);
  assert.equal(LICENSE_GROUP_MEMBERSHIP_COMMAND.readbackRequired, true);

  // Default: off.
  assert.deepEqual({ ...licenseGroupWriteGate() }, { enabled: false, reason: "WRITE_NOT_APPROVED" });
  // Opting the deployment in is not enough; the command itself stays unaccepted.
  assert.deepEqual({ ...licenseGroupWriteGate({ approved: true, env: { UNETWORK_LIVE_MUTATIONS: "1" } }) }, { enabled: false, reason: "WRITE_NOT_APPROVED" });
  assert.deepEqual({ ...licenseGroupWriteGate({ approved: true, env: {} }) }, { enabled: false, reason: "WRITE_NOT_APPROVED" });
});

test("the group read is a bounded owned read, not a generic proxy", () => {
  assert.equal(LICENSE_GROUP_READ_SOURCE.origin, "api");
  assert.equal(LICENSE_GROUP_READ_SOURCE.path, "/functions/v1/license_groups_get_all");
  assert.equal(LICENSE_GROUP_READ_SOURCE.method, "POST");
  assert.equal(LICENSE_GROUP_READ_SOURCE.readOnly, true);
  assert.deepEqual([...LICENSE_GROUP_ROUTES], ["/api/licenses/groups/list", "/api/licenses/groups/membership"]);
});

test("the group projection keeps a count and drops the subject-sensitive membership list", () => {
  const groups = projectLicenseGroups([
    { id: "grp_1", name: "Cedar fleet", licenseCount: 12, licenseIds: ["a", "b"], licenses: [{ id: "a" }] , createdAt: "2026-01-01T00:00:00.000Z" },
    { id: "grp_2", name: "Beta pool", licenseIds: ["c", "d", "e"] },
  ]);
  assert.deepEqual(groups.map(group => ({ ...group })), [
    { id: "grp_1", name: "Cedar fleet", licenseCount: 12 },
    { id: "grp_2", name: "Beta pool", licenseCount: 3 },
  ]);
  for (const group of groups) {
    assert.equal(Object.hasOwn(group, "licenseIds"), false);
    assert.equal(Object.hasOwn(group, "licenses"), false);
    assert.equal(Object.hasOwn(group, "createdAt"), false);
  }
  // A wrapper is accepted; an unreported count falls back to 0 rather than null.
  assert.deepEqual(projectLicenseGroups({ groups: [{ id: "grp_3", name: "No count" }] }).map(group => ({ ...group })), [{ id: "grp_3", name: "No count", licenseCount: 0 }]);
  assert.deepEqual(projectLicenseGroups({ groups: [] }), []);
});

test("malformed groups are skipped and an unreadable payload is refused", () => {
  assert.equal(normalizeLicenseGroup({ id: "grp_4", name: "ok", licenseCount: 1 }).licenseCount, 1);
  assert.equal(normalizeLicenseGroup({ id: "not a valid id!", name: "ok", licenseCount: 1 }), null);
  assert.equal(normalizeLicenseGroup({ id: "grp_5", name: "bad\u0007name", licenseCount: 1 }), null);
  assert.equal(normalizeLicenseGroup({ id: "grp_6", name: "x".repeat(81) }), null);
  assert.equal(normalizeLicenseGroup("nope"), null);
  assert.deepEqual(projectLicenseGroups([{ id: "grp_7", name: "kept" }, { bad: true }]).map(group => group.id), ["grp_7"]);

  assert.throws(() => projectLicenseGroups("nope"), error => error.code === "LICENSE_GROUP_RESPONSE_INVALID");
  assert.throws(() => projectLicenseGroups(null), error => error.code === "LICENSE_GROUP_RESPONSE_INVALID");
});

test("membership input is bounded and de-duplicated", () => {
  assert.deepEqual(normalizeMembershipLicenseIds(["a", "a", "b"]), ["a", "b"]);
  assert.throws(() => normalizeMembershipLicenseIds([]), error => error.code === "LICENSE_GROUP_MEMBERSHIP_INVALID");
  assert.throws(() => normalizeMembershipLicenseIds("a"), error => error.code === "LICENSE_GROUP_MEMBERSHIP_INVALID");
  assert.throws(() => normalizeMembershipLicenseIds(["a", 7]), error => error.code === "LICENSE_GROUP_MEMBERSHIP_INVALID");
  assert.throws(() => normalizeMembershipLicenseIds(Array.from({ length: MAX_GROUP_MEMBERSHIP_LICENSES + 1 }, (_, index) => `license-${index}`)), error => error.code === "LICENSE_GROUP_MEMBERSHIP_INVALID");
  assert.equal(normalizeMembershipLicenseIds(Array.from({ length: MAX_GROUP_MEMBERSHIP_LICENSES }, (_, index) => `license-${index}`)).length, MAX_GROUP_MEMBERSHIP_LICENSES);
  assert.equal(normalizeGroupId("grp_1"), "grp_1");
  assert.throws(() => normalizeGroupId("nope!"), error => error.code === "LICENSE_GROUP_TARGET_INVALID");
});

test("ownership is checked before a membership write and refuses a foreign license", () => {
  assert.equal(assertOwnedLicenseIds(new Set(["a", "b"]), ["a"]), true);
  assert.throws(() => assertOwnedLicenseIds(["a"], ["a", "b"]), error => error.code === "LICENSE_OWNER_UNVERIFIED");

  // With the gate off, the write is refused without reading ownership at all.
  const blocked = evaluateGroupMembershipWrite({ ownedIds: [], licenseIds: ["not-owned"] });
  assert.equal(blocked.state, "blocked");
  assert.equal(blocked.reason, "WRITE_NOT_APPROVED");

  // A test-injected open gate still refuses a license the account does not own.
  assert.throws(() => evaluateGroupMembershipWrite({ ownedIds: ["owned-1"], licenseIds: ["owned-1", "somebody-elses"], gate: { enabled: true, reason: "ENABLED" } }), error => error.code === "LICENSE_OWNER_UNVERIFIED");
  const approved = evaluateGroupMembershipWrite({ ownedIds: ["owned-1"], licenseIds: ["owned-1"], gate: { enabled: true, reason: "ENABLED" } });
  assert.equal(approved.state, "approved");
  assert.equal(approved.command, LICENSE_GROUP_MEMBERSHIP_COMMAND.id);
});

function fakeSessions(session) {
  return { async requireSession() { return session; } };
}

test("the list route serves the projection and the membership route always refuses in this build", async () => {
  const session = { accessToken: "token", walletAddress: "0x0000000000000000000000000000000000000001" };
  const reads = [];
  const commands = createLicenseGroupCommands({
    sessions: fakeSessions(session),
    readOwnedLicense: async (_session, selection) => { reads.push(selection.licenseId); return { id: selection.licenseId, alias: "own" }; },
    readGroups: async () => [{ id: "grp_1", name: "Cedar", licenseCount: 2, licenseIds: ["a", "b"] }],
    request: async () => { throw new Error("the provider must not be reached"); },
    now: () => Date.parse("2026-09-18T12:00:00.000Z"),
  });

  const listed = await commands.run("/api/licenses/groups/list", {}, {});
  assert.deepEqual(listed.groups.map(group => ({ ...group })), [{ id: "grp_1", name: "Cedar", licenseCount: 2 }]);
  assert.equal(listed.observedAt, "2026-09-18T12:00:00.000Z");

  await assert.rejects(commands.run("/api/licenses/groups/membership", {}, { groupId: "grp_1", licenseIds: ["owned-1"] }), error => error.code === "GROUP_WRITE_NOT_APPROVED" && error.status === 503);
  // The refusal happens before any per-license ownership read or provider call.
  assert.deepEqual(reads, []);

  await assert.rejects(commands.run("/api/licenses/groups/membership", {}, { groupId: "grp_1", licenseIds: ["owned-1"], extra: true }), error => error.code === "LICENSE_GROUP_REQUEST_INVALID");
  await assert.rejects(commands.run("/api/licenses/other", {}, {}), error => error.code === "APP_ROUTE_NOT_FOUND");
});

test("the list route rejects a non-empty body and an oversized response", async () => {
  const session = { accessToken: "token" };
  const commands = createLicenseGroupCommands({
    sessions: fakeSessions(session),
    readOwnedLicense: async (_session, selection) => ({ id: selection.licenseId }),
    readGroups: async () => Array.from({ length: 501 }, (_, index) => ({ id: `grp_${index}`, name: `Group ${index}`, licenseCount: 0 })),
    request: async () => { throw new Error("unused"); },
  });
  await assert.rejects(commands.run("/api/licenses/groups/list", {}, { unexpected: true }), error => error.code === "LICENSE_GROUP_REQUEST_INVALID");
  await assert.rejects(commands.run("/api/licenses/groups/list", {}, {}), error => error.code === "LICENSE_GROUP_RESPONSE_TOO_LARGE");
});
