import assert from "node:assert/strict";
import test from "node:test";
import { changePassTerms, licensePassAdminToolsEnabledFromEnv, previewPassTerms, refusePassExtension, settingsDefaultsOnlyResult, TERMS_CHANGE_WARNING, updatePassAlias } from "./license-pass-admin-tools.mjs";
import { getLeaseWriteCommand } from "./lease-actions.mjs";

test("License Pass admin tools are off unless the flag is exactly the string 1", () => {
  assert.equal(licensePassAdminToolsEnabledFromEnv(), false);
  for (const value of [null, "0", "true", "yes", " 1", 1, true]) {
    assert.equal(licensePassAdminToolsEnabledFromEnv({ NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED: value }), false);
  }
  assert.equal(licensePassAdminToolsEnabledFromEnv({ NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED: "1" }), true);
});

function aliasFixture() {
  let current = "old", writes = 0;
  const args = { env: { NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED: "1" }, licenseId: "license-1", alias: " new ",
    readOwnedRow: async id => ({ id, alias: current }), reserveWrite: async () => true,
    writeAlias: async body => { writes++; current = body.alias; } };
  return { args, writes: () => writes };
}

test("alias trims, counts UTF-16 units and permits clearing", async () => {
  const f = aliasFixture();
  assert.deepEqual(await updatePassAlias(f.args), { status: "confirmed", alias: "new" });
  f.args.alias = `  ${"😀".repeat(12)}  `;
  assert.equal((await updatePassAlias(f.args)).status, "confirmed");
  f.args.alias = `${"😀".repeat(12)}x`;
  assert.equal((await updatePassAlias(f.args)).reasonCode, "ALIAS_INVALID");
  f.args.alias = "  ";
  assert.deepEqual(await updatePassAlias(f.args), { status: "confirmed", alias: "" });
  assert.equal(f.writes(), 3);
});

test("alias requires readback and does not retry an uncertain write", async () => {
  const f = aliasFixture();
  f.args.writeAlias = async () => { throw new Error("uncertain"); };
  assert.deepEqual(await updatePassAlias(f.args), { status: "unconfirmed" });
});

test("successful write with stale readback remains unconfirmed", async () => {
  const f = aliasFixture();
  let writes = 0;
  f.args.writeAlias = async body => { writes++; assert.deepEqual(body, { alias: "new", licenseId: "license-1" }); };
  assert.deepEqual(await updatePassAlias(f.args), { status: "unconfirmed" });
  assert.equal(writes, 1);
});

test("an already matching alias is a no-op, even if a write would be uncertain", async () => {
  const f = aliasFixture();
  f.args.alias = "old";
  assert.deepEqual(await updatePassAlias(f.args), { status: "unchanged", alias: "old" });
  assert.equal(f.writes(), 0);
});

test("alias returns a safe provider 4xx code and treats 429 as uncertain", async () => {
  const f = aliasFixture();
  f.args.writeAlias = async () => { throw Object.assign(new Error(), { code: "PROVIDER_HTTP_409" }); };
  assert.deepEqual(await updatePassAlias(f.args), { status: "refused", reasonCode: "PROVIDER_HTTP_409" });
  f.args.writeAlias = async () => { throw Object.assign(new Error(), { code: "UNETWORK_CAPTCHA_REQUIRED", status: 403 }); };
  assert.deepEqual(await updatePassAlias(f.args), { status: "refused", reasonCode: "UNETWORK_CAPTCHA_REQUIRED" });
  f.args.writeAlias = async () => { throw Object.assign(new Error(), { code: "PROVIDER_HTTP_429" }); };
  assert.deepEqual(await updatePassAlias(f.args), { status: "unconfirmed" });
  let delay = 0;
  f.args.deferWrites = async value => { delay = value; };
  f.args.writeAlias = async () => { throw Object.assign(new Error(), { code: "PROVIDER_HTTP_429", retryAfterMs: 5000 }); };
  assert.deepEqual(await updatePassAlias(f.args), { status: "unconfirmed" });
  assert.equal(delay, 5000);
});

test("alias fails closed without flag, ownership or pacing", async () => {
  const f = aliasFixture();
  f.args.env = {};
  assert.equal((await updatePassAlias(f.args)).reasonCode, "ADMIN_TOOLS_DISABLED");
  f.args.env = { NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED: "1" };
  f.args.readOwnedRow = async () => null;
  assert.equal((await updatePassAlias(f.args)).reasonCode, "ALIAS_OWNER_UNVERIFIED");
  f.args.readOwnedRow = async id => ({ id });
  f.args.reserveWrite = async () => false;
  assert.equal((await updatePassAlias(f.args)).reasonCode, "ALIAS_RATE_LIMITED");
  assert.equal(f.writes(), 0);
});

test("terms change requires an enabled flag, explicit confirmation and consumed preview", async () => {
  let consumed = 0, calls = 0;
  const preview = { target: "synthetic-target" };
  const args = { env: { NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED: "1" }, previewId: "synthetic-preview", confirm: true,
    consumePreview: async () => { consumed++; return preview; }, reissue: async value => { calls++; assert.equal(value, preview); return { status: "reissued" }; } };
  assert.equal((await changePassTerms({ ...args, env: {} })).reasonCode, "ADMIN_TOOLS_DISABLED");
  assert.equal((await changePassTerms({ ...args, confirm: false })).reasonCode, "TERMS_CONFIRM_REQUIRED");
  assert.equal((await changePassTerms({ ...args, consumePreview: async () => null })).reasonCode, "TERMS_PREVIEW_REQUIRED");
  assert.equal(consumed, 0);
  assert.deepEqual(await changePassTerms(args), { status: "reissued" });
  assert.equal(consumed, 1);
  assert.equal(calls, 1);
  assert.match(TERMS_CHANGE_WARNING, /new code.*12 months.*unbound.*re-claim/i);
});

test("settings response identifies future defaults only", () => {
  assert.deepEqual(settingsDefaultsOnlyResult({ status: "saved" }), { status: "saved", scope: "future defaults only" });
});

test("pass extensions stay review-only regardless of the admin flag", () => {
  assert.equal(refusePassExtension().reasonCode, "ADMIN_TOOLS_DISABLED");
  assert.equal(refusePassExtension({ NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED: "1" }).reasonCode, "EXTEND_REVIEW_ONLY");
  for (const id of ["license-pass.extension.extend", "license-pass.extension.bulk-extend"]) assert.equal(getLeaseWriteCommand(id).liveAccepted, false);
});

test("terms preview validates and records the terms before returning its warning", async () => {
  const terms = { sharePercentage: 50, durationMonths: 12, minUptimePercentage: 30, marketplaceOn: false };
  let stored;
  const args = { env: { NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED: "1" }, terms, savePreview: async value => { stored = value; return "preview"; } };
  const result = await previewPassTerms(args);
  assert.equal(result.status, "preview");
  assert.deepEqual(stored, terms);
  assert.equal(result.warning, TERMS_CHANGE_WARNING);
  assert.equal((await previewPassTerms({ ...args, terms: { ...terms, durationMonths: 13 } })).reasonCode, "TERMS_INVALID");
  assert.equal((await previewPassTerms({ ...args, env: {} })).reasonCode, "ADMIN_TOOLS_DISABLED");
});
