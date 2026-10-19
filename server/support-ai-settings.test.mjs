import test from "node:test";
import assert from "node:assert/strict";
import { createD1SupportAISettingsStore } from "./storage/d1-support-ai-settings.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";
import { createLunaSettings, LUNA_TERMS, lunaRatesCurrent, platformSupportFundingAvailable, parseLunaSettingsCommand, verifyLunaModelAccess } from "./support-ai-settings.mjs";

const KEY = "sk-" + "synthetic-key-only-for-tests";
const SESSION = { tenantId: "acct_settings_one", subjectId: "owner-one" };
const now = () => Date.parse("2026-10-02T12:00:00Z");
const enable = revision => ({ action: "enable", revision, termsVersion: LUNA_TERMS.version, dataConsent: true, budgetConsent: true });
async function harness(t, options = {}) {
  const db = createSqliteD1(); db.exec(readMigrationSql()); t.after(() => db.close());
  const store = createD1SupportAISettingsStore({ db, storageKey: "ab".repeat(32) });
  const calls = [];
  const service = createLunaSettings({ store, now, fetchImpl: async (url, init) => { calls.push({ url, init }); return Response.json({ object: "model", id: "gpt-6-luna" }); }, ...options });
  const save = () => service.command(SESSION, { action: "save_key", revision: null, apiKey: KEY });
  return { db, store, calls, service, save };
}

test("key stays encrypted, API status never returns key material; saved key stays disabled until exact consent", async t => {
  const h = await harness(t); const empty = await h.service.status(SESSION);
  assert.equal(empty.keyConfigured, false); assert.equal(empty.remainingRuns, 10);
  const saved = await h.save(); assert.equal(saved.keyConfigured, true); assert.equal(saved.enabled, false);
  assert.equal(await h.service.enabled(SESSION), false);
  const raw = await h.db.prepare("SELECT * FROM support_ai_settings").first();
  assert.match(raw.payload, /^v1\./); assert.doesNotMatch(JSON.stringify(raw), /synthetic-key|apiKey|consentAcceptedAt/);
  const active = await h.service.command(SESSION, enable(saved.revision));
  assert.equal(active.enabled, true); assert.equal(active.usedRuns, 0); assert.equal((await h.service.runtime(SESSION)).apiKey, KEY);
  assert.doesNotMatch(JSON.stringify(active), /synthetic-key|apiKey/);
  assert.equal(h.calls.length, 2); for (const { url, init } of h.calls) {
    assert.equal(url, "https://api.openai.com/v1/models/gpt-6-luna"); assert.equal(init.method, "GET"); assert.equal(init.body, undefined); assert.equal(init.redirect, "manual");
  }
});

test("strict commands reject forged account/credentials/consent, with no model traffic", async t => {
  const h = await harness(t);
  for (const patch of [{ dataConsent: false }, { budgetConsent: false }, { termsVersion: "old" }, { termsVersion: undefined }]) {
    await assert.rejects(h.service.command(SESSION, { ...enable(null), ...patch }), { code: "LUNA_CONSENT_REQUIRED" });
  }
  for (const body of [{ action: "disable", revision: null, tenantId: "foreign" }, { action: "save_key", revision: null, apiKey: "malformed" }, { action: "enable", revision: null, apiKey: KEY }, { action: "disable" }, { action: "delete_key", revision: null, dataConsent: true }]) assert.throws(() => parseLunaSettingsCommand(body));
  assert.equal(h.calls.length, 0);
});

test("tenant/subject binding, ciphertext replay, wrong key and corruption fail closed", async t => {
  const h = await harness(t); await h.save();
  assert.equal((await h.service.status({ ...SESSION, tenantId: "other-tenant" })).keyConfigured, false);
  await assert.rejects(h.service.status({ ...SESSION, subjectId: "other-owner" }), { code: "LUNA_OWNER_REQUIRED" });
  const row = await h.db.prepare("SELECT * FROM support_ai_settings").first();
  for (const column of ["tenant_id", "subject_id", "revision", "updated_at"]) {
    const replacement = column === "updated_at" ? "2026-10-03T00:00:00Z" : "replayed";
    await h.db.prepare(`UPDATE support_ai_settings SET ${column} = ?`).bind(replacement).run();
    await assert.rejects(h.store.load(column === "tenant_id" ? replacement : SESSION.tenantId, column === "subject_id" ? replacement : SESSION.subjectId), /STORAGE_DECRYPT_FAILED/);
    await h.db.prepare(`UPDATE support_ai_settings SET ${column} = ?`).bind(row[column]).run();
  }
  await assert.rejects(createD1SupportAISettingsStore({ db: h.db, storageKey: "cd".repeat(32) }).load(SESSION.tenantId, SESSION.subjectId), /STORAGE_DECRYPT_FAILED/);
  await h.db.prepare("UPDATE support_ai_settings SET payload = ?").bind(JSON.stringify({ apiKey: KEY })).run();
  await assert.rejects(h.store.load(SESSION.tenantId, SESSION.subjectId), /STORAGE_ENVELOPE_INVALID/);
});

test("late save cannot undo disable/delete and revocation invalidates captured runtime revisions", async t => {
  const h = await harness(t); const saved = await h.save(); const active = await h.service.command(SESSION, enable(saved.revision));
  const captured = await h.service.runtime(SESSION);
  const disabled = await h.service.command(SESSION, { action: "disable", revision: active.revision });
  await assert.rejects(h.service.runtime(SESSION, captured.revision), { code: "SUPPORT_ASSIST_DISABLED" });
  await assert.rejects(h.service.command(SESSION, enable(active.revision)), { code: "LUNA_SETTINGS_CHANGED" });
  const enabled = await h.service.command(SESSION, enable(disabled.revision));
  const deleted = await h.service.command(SESSION, { action: "delete_key", revision: enabled.revision });
  assert.equal(deleted.enabled, false); assert.equal(deleted.keyConfigured, false);
  await assert.rejects(h.service.runtime(SESSION), { code: "SUPPORT_ASSIST_DISABLED" });
  await assert.rejects(h.service.command(SESSION, { action: "save_key", revision: enabled.revision, apiKey: KEY }), { code: "LUNA_SETTINGS_CHANGED" });
});

test("concurrent first saves have one durable winner; post-check session expiry stores no key", async t => {
  const h = await harness(t);
  const results = await Promise.allSettled([h.save(), h.save()]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(results.find(result => result.status === "rejected").reason.code, "LUNA_SETTINGS_CHANGED");
  const other = { tenantId: "acct_other", subjectId: "other" };
  await assert.rejects(h.service.command(other, { action: "save_key", revision: null, apiKey: KEY }, { assertSession: () => { throw Object.assign(new Error("SIGN_IN_REQUIRED"), { code: "SIGN_IN_REQUIRED", status: 401 }); } }), { code: "SIGN_IN_REQUIRED" });
  assert.equal(await h.store.load(other.tenantId, other.subjectId), null);
});

test("all ten existing/error/no-reply reservations survive deletion, key rotation and new service instances", async t => {
  const h = await harness(t); const saved = await h.save();
  for (let index = 0; index < 10; index++) await h.db.prepare("INSERT INTO support_runs (tenant_id,run_id,scope_id,idempotency_key,conversation_id,license_id,payload,created_at,updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(SESSION.tenantId, `r${index}`, "scope", `k${index}`, "conversation", "license", "{}", `2026-09-${index + 1}T00:00:00Z`, "2026-10-01T00:00:00Z").run();
  await assert.rejects(h.service.command(SESSION, enable(saved.revision)), { code: "SUPPORT_PILOT_LIMIT_REACHED" });
  const deleted = await h.service.command(SESSION, { action: "delete_key", revision: saved.revision });
  const rotated = await h.service.command(SESSION, { action: "save_key", revision: deleted.revision, apiKey: KEY + "-rotated" });
  assert.equal(rotated.usedRuns, 10); assert.equal(rotated.remainingRuns, 0);
  const restarted = createLunaSettings({ store: createD1SupportAISettingsStore({ db: h.db, storageKey: "ab".repeat(32) }), now });
  assert.equal((await restarted.status(SESSION)).remainingRuns, 0);
  await assert.rejects(restarted.command(SESSION, enable(rotated.revision)), { code: "SUPPORT_PILOT_LIMIT_REACHED" });
});

test("expired pricing pauses previously enabled settings and refuses enable without more provider calls", async t => {
  const h = await harness(t); const saved = await h.save(); const active = await h.service.command(SESSION, enable(saved.revision));
  const expired = createLunaSettings({ store: h.store, now: () => Date.parse(LUNA_TERMS.pricingValidUntil), fetchImpl: () => assert.fail("No provider request after pricing expiry") });
  assert.equal((await expired.status(SESSION)).enabled, false);
  await assert.rejects(expired.runtime(SESSION), { code: "LUNA_PRICING_REVIEW_REQUIRED" });
  await assert.rejects(expired.command(SESSION, enable(active.revision)), { code: "LUNA_PRICING_REVIEW_REQUIRED" });
});

test("platform-funded support fails closed outside the verified model-price window", () => {
  const now = value => () => Date.parse(value);
  const valid = { consent: true, budgetApproved: true, apiKey: "synthetic-platform-key" };
  assert.equal(lunaRatesCurrent(now(LUNA_TERMS.pricingVerifiedAt)), true);
  assert.equal(platformSupportFundingAvailable({ ...valid, now: now(LUNA_TERMS.pricingVerifiedAt) }), true);
  assert.equal(lunaRatesCurrent(now(LUNA_TERMS.pricingValidUntil)), false);
  assert.equal(platformSupportFundingAvailable({ ...valid, now: now(LUNA_TERMS.pricingValidUntil) }), false);
  assert.equal(platformSupportFundingAvailable({ ...valid, consent: false, now: now("2026-10-15T00:00:00Z") }), false);
  assert.equal(platformSupportFundingAvailable({ ...valid, budgetApproved: false, now: now("2026-10-15T00:00:00Z") }), false);
  assert.equal(platformSupportFundingAvailable({ ...valid, apiKey: "", now: now("2026-10-15T00:00:00Z") }), false);
});

test("model checks cannot echo provider secrets, follow redirects, accept wrong models or unbounded responses", async () => {
  for (const [response, code] of [[new Response(KEY, { status: 401 }), "LUNA_KEY_ACCESS_DENIED"], [new Response(KEY, { status: 403 }), "LUNA_KEY_ACCESS_DENIED"], [new Response(KEY, { status: 404 }), "LUNA_MODEL_UNAVAILABLE"], [new Response(KEY, { status: 429 }), "LUNA_ACCESS_CHECK_FAILED"], [Response.json({ object: "model", id: "wrong" }), "LUNA_MODEL_UNAVAILABLE"], [new Response("x".repeat(20_000)), "LUNA_ACCESS_CHECK_FAILED"], [new Response(KEY), "LUNA_ACCESS_CHECK_FAILED"]]) {
    await assert.rejects(verifyLunaModelAccess(KEY, async (_url, options) => { assert.equal(options.redirect, "manual"); return response; }), error => error.code === code && !error.message.includes(KEY));
  }
  await assert.rejects(verifyLunaModelAccess(KEY, () => { throw new Error(KEY); }), error => error.code === "LUNA_ACCESS_CHECK_FAILED" && !error.message.includes(KEY));
});

test("owner assertion and missing durable storage stop all credential operations", async t => {
  const h = await harness(t, { assertOwner: () => { throw Object.assign(new Error("LUNA_OWNER_REQUIRED"), { code: "LUNA_OWNER_REQUIRED", status: 403 }); } });
  await assert.rejects(h.save(), { code: "LUNA_OWNER_REQUIRED" }); assert.equal(h.calls.length, 0);
  await assert.rejects(createLunaSettings().command(SESSION, { action: "save_key", revision: null, apiKey: KEY }), { code: "LUNA_STORAGE_UNAVAILABLE" });
});
