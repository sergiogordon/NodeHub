import assert from "node:assert/strict";
import test from "node:test";
import { createAdminTermsCommands } from "./license-pass-admin-terms.mjs";

test("terms preview is owner and target bound and confirmation rechecks both", async () => {
  const env = { NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED: "1" };
  let session = { tenantId: "tenant", subjectId: "owner", walletAddress: "wallet" }, clock = 0, calls = 0, targetAllowed = true;
  const rows = new Map();
  const commands = createAdminTermsCommands({ env, now: () => clock, sessions: { requireSession: async () => session },
    assertOwner: async value => { if (value.subjectId !== "owner") throw Object.assign(new Error("OWNER_REQUIRED"), { status: 403 }); },
    readTarget: async (value, reservationId) => targetAllowed ? { tenantId: value.tenantId, reservationId } : null,
    previews: { create: async value => { rows.set(value.id, value); return true; }, read: async query => {
      const value = rows.get(query.id);
      return value && ["tenantId", "subjectId", "walletAddress"].every(key => value[key] === query[key]) ? value : null;
    }, claim: async query => { const value = rows.get(query.id); if (!value || value.tenantId !== query.tenantId || value.subjectId !== query.subjectId || value.walletAddress !== query.walletAddress || (!value.started && value.expiresAt <= query.now)) return null; value.started = true; return value; } }, reissue: async ({ terms }) => { calls++; return { status: "reissued", terms }; } });
  const terms = { sharePercentage: 60, durationMonths: 3, minUptimePercentage: 40, marketplaceOn: false };
  const preview = await commands.preview({}, { reservationId: "reservation-one", terms });
  assert.equal(preview.status, "preview");
  assert.equal((await commands.confirm({}, { previewId: preview.previewId })).reasonCode, "TERMS_CONFIRM_REQUIRED");
  session = { ...session, subjectId: "other" };
  await assert.rejects(commands.confirm({}, { previewId: preview.previewId, confirm: true }), { status: 403 });
  session = { ...session, subjectId: "owner", tenantId: "other" };
  assert.equal((await commands.confirm({}, { previewId: preview.previewId, confirm: true })).reasonCode, "TERMS_PREVIEW_REQUIRED");
  session = { ...session, tenantId: "tenant" };
  targetAllowed = false;
  assert.equal((await commands.confirm({}, { previewId: preview.previewId, confirm: true })).reasonCode, "TERMS_TARGET_UNAVAILABLE");
  targetAllowed = true;
  assert.deepEqual(await commands.confirm({}, { previewId: preview.previewId, confirm: true }), { status: "reissued", terms });
  assert.equal(calls, 1);
  clock = 120000;
  assert.equal((await commands.confirm({}, { previewId: preview.previewId, confirm: true })).status, "reissued");
  env.NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED = "0";
  assert.equal((await commands.preview({}, { reservationId: "reservation-one", terms })).reasonCode, "ADMIN_TOOLS_DISABLED");
});
