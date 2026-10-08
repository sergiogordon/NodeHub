import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { knowledgeHarness, syntheticPNG } from "./fixtures/knowledge-harness.mjs";
import { syntheticPDF } from "./fixtures/knowledge-files.mjs";
import { configureSyntheticGoogle } from "./fixtures/google-ocr.mjs";
import { createAccountAcceptance, ACCOUNT_ACCEPTANCE_ROUTE as route } from "./account-acceptance.mjs";
import { createGoogleVision } from "./support-providers/google-vision.mjs";
const root = "/api/settings/luna/knowledge";
const okay = r => { assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.data; };
const status = async h => okay(await h.call(route));
const choice = (s, action = "accept_google") => ({ scope: s.scope, revision: s.revision, mutationId: crypto.randomUUID(), action, termsVersion: s.termsVersion, privacyVersion: s.privacyVersion, googleVersion: s.googleVersion });
async function harness(t, options = {}) { const h = await knowledgeHarness({ guideGate: true }); t.after(() => h.db.close()); const fields = await configureSyntheticGoogle(h, { accept: false, ...options }); return { h, fields }; }
async function source(h, fields) { const k = okay(await h.call(root)); return h.call(root, { action: "import", revision: k.revision, idempotencyKey: crypto.randomUUID(), image: syntheticPNG, mime: "image/png", ...fields }); }
async function guide(h, fields, pages = [{ image: true }]) { return okay(await h.call(root + "/guides", { file: syntheticPDF(pages), name: "synthetic.pdf", mime: "application/pdf", idempotencyKey: crypto.randomUUID(), ...fields })); }
const events = async h => (await h.db.prepare("SELECT * FROM account_acceptance_events WHERE account_id=? ORDER BY recorded_at, rowid").bind(h.tenantId).all()).results;

test("existing sign-in and legacy upload flags never fabricate current acceptance; direct API fails before provider or reservation", async t => {
  const { h, fields } = await harness(t);
  const s = await status(h); assert.equal(s.current, false); assert.equal(s.googleAccepted, false); assert.equal(s.revision, null);
  for (const flag of [undefined, false, true]) { const r = await source(h, { ...fields, consent: flag }); assert.equal(r.status, 403); assert.equal(r.body.error.code, "ACCOUNT_GOOGLE_ACCEPTANCE_REQUIRED"); }
  assert.equal((await events(h)).length, 0); assert.equal(h.state.googleCalls.length, 0);
  assert.equal((await h.db.prepare("SELECT count(*) n FROM luna_ocr_reservations").first()).n, 0);
});

test("explicit current choice survives restart; repeated uploads need no checkbox and use actual acceptance provenance", async t => {
  const { h, fields } = await harness(t);
  const accepted = okay(await h.call(route, choice(await status(h))));
  h.restart(); assert.equal((await status(h)).googleAccepted, true);
  const { consent: _flag, ...withoutCheckbox } = fields;
  for (let n = 0; n < 2; n++) {
    let k = okay(await source(h, withoutCheckbox));
    for (let i = 0; i < 60 && ["queued", "running"].includes(k.jobs[0].state); i++) { await new Promise(r => setTimeout(r, 5)); k = okay(await h.call(root)); }
    assert.equal(k.jobs[0].state, "review");
    assert.equal(k.jobs[0].consentAudit.acceptedAt, accepted.acceptedAt);
    assert.equal(k.jobs[0].consentAudit.accountAcceptance.revision, accepted.revision);
  }
  assert.equal(h.state.googleCalls.length, 2); assert.equal((await events(h)).length, 1);
});

test("declining Google permits local native PDF extraction; withdrawal blocks queued jobs and old retries", async t => {
  const { h, fields } = await harness(t);
  let s = okay(await h.call(route, choice(await status(h), "decline_google")));
  assert.equal(s.current, true); assert.equal(s.googleAccepted, false);
  let j = await guide(h, fields, [{ text: "Native private source." }]);
  j = okay(await h.call(`${root}/guides/${j.id}/step`, {})); assert.equal(j.state, "ready"); assert.equal(h.state.googleCalls.length, 0);
  const acceptRequest = choice(s); s = okay(await h.call(route, acceptRequest));
  j = await guide(h, { ...fields, consent: false }); assert.equal(j.accountAcceptance.revision, s.revision);
  s = okay(await h.call(route, choice(s, "revoke_google"))); assert.equal(s.googleAccepted, false);
  j = okay(await h.call(`${root}/guides/${j.id}/step`, {})); assert.equal(j.state, "approval_required");
  assert.equal((await h.call(route, acceptRequest)).status, 409); assert.equal(h.state.googleCalls.length, 0);
  assert.deepEqual((await events(h)).map(e => e.google_decision), ["declined", "accepted", "revoked"]);
});

test("material version update requires explicit review; stale clients and forged payloads cannot accept", async t => {
  const { h, fields } = await harness(t);
  const s = okay(await h.call(route, choice(await status(h))));
  await h.db.prepare("UPDATE account_acceptance SET privacy_version='older-policy' WHERE account_id=?").bind(h.tenantId).run();
  assert.equal((await status(h)).current, false); assert.equal((await source(h, fields)).status, 403);
  for (const patch of [{ googleVersion: "old" }, { privacyVersion: "old" }, { termsVersion: "old" }]) assert.equal((await h.call(route, { ...choice(s), ...patch })).status, 409);
  for (const patch of [{ scope: "another-account" }, { accountId: h.tenantId }, { acceptedAt: "yesterday" }, { action: "yes" }, { mutationId: "invalid" }]) assert.equal((await h.call(route, { ...choice(s), ...patch })).status, 400);
  assert.equal((await events(h)).length, 1);
  assert.equal(okay(await h.call(route, choice(await status(h)))).googleAccepted, true);
});

test("account and subject isolation plus tenant switching fence every acceptance and provider check", async t => {
  const { h, fields } = await harness(t);
  const s = okay(await h.call(route, choice(await status(h))));
  const other = await knowledgeHarness({ db: h.db, subject: "other-owner" });
  await configureSyntheticGoogle(other, { accept: false });
  assert.equal((await status(other)).googleAccepted, false);
  assert.equal((await other.call(route, choice(s))).status, 400);
  assert.equal((await source(other, fields)).status, 403);
  const a = createAccountAcceptance({ db: h.db });
  await assert.rejects(a.requireGoogle({ tenantId: h.tenantId, subjectId: "other-owner" }), { code: "ACCOUNT_GOOGLE_ACCEPTANCE_REQUIRED" });
  await assert.rejects(a.requireGoogle({ tenantId: other.tenantId, subjectId: h.subject }), { code: "ACCOUNT_GOOGLE_ACCEPTANCE_REQUIRED" });
  assert.equal((await events(h)).length, 1);
});

test("origin, CSRF, revoked sessions and incompatible methods reject without an acceptance event", async t => {
  const { h } = await harness(t); const body = choice(await status(h));
  for (const requestOrigin of ["https://foreign.example", ""]) assert.equal((await h.call(route, body, { requestOrigin })).status, 403);
  assert.equal((await h.call(route, body, { cookie: "" })).status, 401);
  assert.equal((await h.call(route + "?unsafe=1", body)).status, 400);
  okay(await h.call("/api/auth/logout", {}));
  assert.equal((await h.call(route, body)).status, 401); assert.equal((await events(h)).length, 0);
});

test("unknown outcomes retry idempotently; concurrent choices commit one audited decision", async t => {
  const { h } = await harness(t); const s = await status(h), body = choice(s);
  const a = okay(await h.call(route, body)); const retry = okay(await h.call(route, body)); assert.equal(retry.revision, a.revision); assert.equal((await events(h)).length, 1);
  assert.equal((await h.call(route, { ...body, action: "decline_google" })).status, 409);
  const commands = [choice(a, "decline_google"), choice(a, "revoke_google")];
  const responses = await Promise.all(commands.map(b => h.call(route, b)));
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]); assert.equal((await events(h)).length, 2);
});

test("audit failure rolls back acceptance, and missing migration fails closed", async t => {
  const { h, fields } = await harness(t);
  h.db.exec("CREATE TRIGGER fail_consent_audit BEFORE INSERT ON account_acceptance_events BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END;");
  assert.equal((await h.call(route, choice(await status(h)))).status, 503); assert.equal((await status(h)).googleAccepted, false);
  assert.equal((await events(h)).length, 0); assert.equal((await source(h, fields)).status, 403);
  h.db.exec("DROP TRIGGER fail_consent_audit; DROP TABLE account_acceptance;");
  assert.equal((await h.call(route)).status, 503); assert.equal((await source(h, fields)).status, 503); assert.equal(h.state.googleCalls.length, 0);
});

test("withdrawal during token preparation prevents OCR transfer; provider changes never fallback", async t => {
  const { h, fields } = await harness(t); let s = okay(await h.call(route, choice(await status(h))));
  const j = await guide(h, fields), external = h.state.externalFetch;
  h.state.externalFetch = async (url, options) => { const r = await external(url, options); if (new URL(url).pathname === "/token") s = okay(await h.call(route, choice(s, "revoke_google"))); return r; };
  await h.call(`${root}/guides/${j.id}/step`, {});
  assert.equal(h.state.googleCalls.length, 0); assert.equal(h.state.calls.length, 0);
  assert.equal((await h.db.prepare("SELECT phase FROM luna_ocr_reservations WHERE tenant_id=?").bind(h.tenantId).first()).phase, "reserved");
  assert.equal((await source(h, { ...fields, ocrProvider: "openai" })).status, 403);
});

test("SQL dispatch fence rejects a consent withdrawal or cross-isolate logout after the last application guard", async t => {
  for (const revoke of ["acceptance", "session"]) {
    const { h, fields } = await harness(t); okay(await h.call(route, choice(await status(h))));
    const j = await guide(h, fields), prepare = h.db.prepare;
    h.db.prepare = sql => {
      const statement = prepare(sql);
      if (!sql.startsWith("UPDATE luna_ocr_reservations SET phase='dispatched'")) return statement;
      return { ...statement, bind(...args) { const bound = statement.bind(...args); return { ...bound, async run() {
        if (revoke === "acceptance") await prepare("UPDATE account_acceptance SET google_decision='revoked' WHERE account_id=?").bind(h.tenantId).run();
        else await prepare("DELETE FROM sessions WHERE account_id=?").bind(h.tenantId).run();
        return bound.run();
      } }; } };
    };
    await h.call(`${root}/guides/${j.id}/step`, {});
    assert.equal(h.state.googleCalls.length, 0, revoke); assert.equal((await prepare("SELECT phase FROM luna_ocr_reservations WHERE tenant_id=?").bind(h.tenantId).first()).phase, "reserved");
  }
});

test("SQL acceptance fence rejects logout committed by another isolate during the write", async t => {
  const { h } = await harness(t); const body = choice(await status(h)); const batch = h.db.batch;
  h.db.batch = async statements => { await h.db.prepare("DELETE FROM sessions WHERE account_id=?").bind(h.tenantId).run(); return batch(statements); };
  assert.equal((await h.call(route, body)).status, 409); assert.equal((await events(h)).length, 0);
  assert.equal((await h.db.prepare("SELECT count(*) n FROM account_acceptance").first()).n, 0);
});

test("standalone Google extractor refuses absent durable acceptance before minting a token", async t => {
  const { h, fields } = await harness(t);
  const g = createGoogleVision({ env: h.env, fetchImpl: () => { assert.fail("unexpected transfer"); } });
  await assert.rejects(g.extract({ session: h.session, consent: fields, mime: "image/png", image: syntheticPNG, attemptId: "synthetic-attempt" }), { code: "ACCOUNT_GOOGLE_ACCEPTANCE_REQUIRED" });
});

test("dispatch ledger records current reacceptance rather than an older upload permission", async t => {
  const { h, fields } = await harness(t); let s = okay(await h.call(route, choice(await status(h))));
  const j = await guide(h, fields), old = s.revision;
  s = okay(await h.call(route, choice(s, "revoke_google"))); s = okay(await h.call(route, choice(s)));
  const done = okay(await h.call(`${root}/guides/${j.id}/step`, {})); assert.equal(done.state, "ready");
  const row = await h.db.prepare("SELECT dispatch_acceptance_json FROM luna_ocr_reservations WHERE tenant_id=?").bind(h.tenantId).first();
  const proof = JSON.parse(row.dispatch_acceptance_json);
  assert.notEqual(proof.revision, old); assert.equal(proof.revision, s.revision); assert.equal(proof.actor, h.subject); assert.equal(proof.acceptedAt, s.acceptedAt);
  assert.equal(proof.termsVersion, s.termsVersion); assert.equal(proof.privacyVersion, s.privacyVersion); assert.equal(proof.googleVersion, s.googleVersion);
  assert.equal(h.state.googleCalls.length, 1);
});

test("a refreshed provider session is durably flushed before its acceptance SQL fence", async t => {
  const { h } = await harness(t); const body = choice(await status(h));
  await h.db.prepare("UPDATE sessions SET access_expires_at=? WHERE account_id=?").bind(Date.now()-1000,h.tenantId).run();
  h.restart();
  const saved = okay(await h.call(route, body)); assert.equal(saved.googleAccepted, true); assert.equal((await events(h)).length, 1);
});

test("normal terms acceptance explicitly binds current disclosure versions and auditable action, without a Google checkbox", async t => {
  const { h, fields } = await harness(t);
  const before = await status(h);
  const body = choice(before, "accept_terms");
  const saved = okay(await h.call(route, body));
  assert.equal(saved.current, true); assert.equal(saved.googleAccepted, true);
  const audit = await events(h);
  assert.equal(audit.length, 1); assert.equal(audit[0].action, "accept_terms");
  assert.equal(audit[0].subject_id, h.subject); assert.equal(audit[0].account_id, h.tenantId);
  assert.equal(audit[0].terms_version, saved.termsVersion); assert.equal(audit[0].privacy_version, saved.privacyVersion);
  assert.equal(audit[0].google_version, saved.googleVersion); assert.equal(audit[0].accepted_at, saved.acceptedAt);
  assert.equal((await h.db.prepare("SELECT action FROM account_acceptance WHERE account_id=?").bind(h.tenantId).first()).action, "accept_terms");
  assert.equal(okay(await h.call(route, body)).revision, saved.revision);
  assert.equal((await h.call(route, { ...body, action: "accept_google" })).status, 409, "same mutation cannot be replayed as a different affirmative action");
  assert.equal((await events(h)).length, 1);
  const noCheckbox = { ...fields }; delete noCheckbox.consent;
  assert.equal((await source(h, noCheckbox)).status, 200);
});

test("terms reacceptance preserves prior declined and revoked choices until explicit restoration", async t => {
  for (const prior of ["decline_google", "revoke_google"]) {
    const { h, fields } = await harness(t);
    let saved = okay(await h.call(route, choice(await status(h), prior === "revoke_google" ? "accept_google" : prior)));
    if (prior === "revoke_google") okay(await h.call(route, choice(saved, prior)));
    await h.db.prepare("UPDATE account_acceptance SET terms_version='nodehub-terms-2026-10-08-v2',privacy_version='nodehub-privacy-2026-10-08-v2',google_version='nodehub-google-ocr-2026-10-08-v1',action=NULL WHERE account_id=?").bind(h.tenantId).run();
    const outdated = await status(h); assert.equal(outdated.current, false); assert.equal(outdated.googleAccepted, false);
    saved = okay(await h.call(route, choice(outdated, "accept_terms")));
    assert.equal(saved.current, true); assert.equal(saved.googleAccepted, false); assert.equal(saved.decision, prior === "decline_google" ? "declined" : "revoked");
    assert.equal((await source(h, fields)).status, 403); assert.equal(h.state.googleCalls.length, 0);
    assert.equal((await events(h)).at(-1).action, "accept_terms");
    saved = okay(await h.call(route, choice(saved, "accept_google")));
    assert.equal(saved.googleAccepted, true); assert.equal((await events(h)).at(-1).action, "accept_google");
  }
});

test("sign-in, status reads, stale terms acceptance and audit migration never backfill agreement", async t => {
  const { h, fields } = await harness(t);
  for (let n = 0; n < 3; n++) { const s = await status(h); assert.equal(s.revision, null); assert.equal(s.googleAccepted, false); }
  const request = choice(await status(h), "accept_terms");
  for (const versions of [{ termsVersion: "nodehub-terms-2026-10-08-v2" }, { privacyVersion: "nodehub-privacy-2026-10-08-v2" }, { googleVersion: "nodehub-google-ocr-2026-10-08-v1" }]) assert.equal((await h.call(route, { ...request, ...versions })).status, 409);
  assert.equal((await h.call(route, { ...request, consent: true })).status, 400);
  assert.equal((await h.db.prepare("SELECT count(*) n FROM account_acceptance").first()).n, 0);
  assert.equal((await events(h)).length, 0); assert.equal((await source(h, fields)).status, 403);
});


test("action audit migration leaves historical agreement and unknown action unchanged", async t => {
  const db = createSqliteD1(); t.after(() => db.close());
  db.exec("CREATE TABLE accounts(id TEXT PRIMARY KEY); CREATE TABLE luna_ocr_reservations(id TEXT PRIMARY KEY); INSERT INTO accounts VALUES('historical-test');");
  db.exec(readFileSync(new URL("../migrations/0025_account_acceptance.sql", import.meta.url), "utf8"));
  await db.prepare("INSERT INTO account_acceptance VALUES('historical-test','owner','old-revision',NULL,'old-mutation','old-terms','old-privacy','old-google','declined','2026-10-01','2026-10-01')").run();
  await db.prepare("INSERT INTO account_acceptance_events VALUES('old-event','historical-test','owner','old-revision','old-terms','old-privacy','old-google','declined','2026-10-01','2026-10-01')").run();
  db.exec(readFileSync(new URL("../migrations/0027_account_acceptance_action.sql", import.meta.url), "utf8"));
  const old = await db.prepare("SELECT * FROM account_acceptance").first();
  const event = await db.prepare("SELECT * FROM account_acceptance_events").first();
  assert.equal(old.action, null); assert.equal(event.action, null);
  assert.equal(old.google_decision, "declined"); assert.equal(event.google_decision, "declined");
  assert.equal(old.terms_version, "old-terms"); assert.equal(old.accepted_at, "2026-10-01");
  assert.equal((await db.prepare("SELECT count(*) n FROM account_acceptance_events").first()).n, 1);
  const record = await createAccountAcceptance({ db }).status({ tenantId: "historical-test", subjectId: "owner" });
  assert.equal(record.current, false); assert.equal(record.googleAccepted, false);
});
