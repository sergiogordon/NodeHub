import { ProviderError } from "./provider-http.mjs";
import { dueCentralScheduleSlot, nextCentralSchedule } from "./reward-review.mjs";
import { ACCOUNT_DISCLOSURE } from "../src/lib/account-disclosure.mjs";

export const OWNER_BETA_CANONICAL_ACCOUNT = "acct_0a61587b405e4210b9fce96dbf3b498b";
const ORIGIN = "https://beta.unetworknodes.io";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const ID = /^[A-Za-z0-9_-]{1,160}$/;
const LEASE_MS = 5 * 60_000;
const safeCode = cause => /^[A-Z0-9_:-]{1,96}$/.test(cause?.code ?? "") ? cause.code : "OWNER_BETA_SCHEDULER_FAILED";
const fail = (code, status = 409) => { throw new ProviderError(code, status); };

/** Fresh canonical authority check for the private broker. It contains no
 * secrets and is intentionally separate from manual native draft permission.
 * The broker must ALSO fence its scheduled ledger INSERT against this exact
 * revision and call this check before each model call and result publication. */
export async function assertOwnerBetaCanonicalCutover({ canonicalDb, expectedSourceSha, expectedManifestDigest, expectedRevision = null, now = Date.now } = {}) {
  if (!canonicalDb?.prepare || !/^[a-f0-9]{40}$/.test(expectedSourceSha ?? "") || !/^[a-f0-9]{64}$/.test(expectedManifestDigest ?? "")
    || expectedRevision !== null && !UUID.test(expectedRevision ?? "") || typeof now !== "function") fail("OWNER_BETA_CUTOVER_INPUT_INVALID", 400);
  const instant = now();
  if (!Number.isSafeInteger(instant) || instant < 0 || instant > 4_102_358_400_000) fail("OWNER_BETA_TIME_INVALID", 500);
  let row;
  try {
    const currentDb = typeof canonicalDb.withSession === 'function' ? canonicalDb.withSession('first-primary') : canonicalDb;
    row = await currentDb.prepare(`SELECT c.*,a.status AS account_status,
      EXISTS(SELECT 1 FROM organization_members m WHERE m.account_id=a.id AND m.subject_id=a.unetwork_subject AND m.wallet_address=a.wallet_address AND m.role='owner') AS is_owner,
      EXISTS(SELECT 1 FROM automation_preferences p WHERE p.tenant_id=c.account_id AND p.message_triage_enabled=0) AS legacy_disabled,
      EXISTS(SELECT 1 FROM automation_work_items w WHERE w.tenant_id=c.account_id AND w.kind='message_triage' AND w.state IN ('queued','running','retry','paused')) AS work_live,
      EXISTS(SELECT 1 FROM automation_runs r WHERE r.tenant_id=c.account_id AND r.kind='message_triage' AND r.state IN ('queued','running')) AS run_live,
      EXISTS(SELECT 1 FROM message_scan_runs s WHERE s.tenant_id=c.account_id AND s.state='running') AS scan_live
      FROM owner_beta_executor_cutovers c JOIN accounts a ON a.id=c.account_id WHERE c.account_id=?`).bind(OWNER_BETA_CANONICAL_ACCOUNT).first();
  } catch { fail("OWNER_BETA_CUTOVER_UNAVAILABLE", 503); }
  if (!row || row.state !== "active" || !UUID.test(row.revision) || !row.approval_reference
    || !Number.isFinite(Date.parse(row.approved_at)) || Date.parse(row.approved_at) > instant) fail("OWNER_BETA_CUTOVER_REQUIRED");
  if (row.account_status !== "active" || row.is_owner !== 1) fail("OWNER_BETA_CANONICAL_OWNER_REQUIRED", 403);
  if (row.source_sha !== expectedSourceSha || row.manifest_sha256 !== expectedManifestDigest || expectedRevision !== null && row.revision !== expectedRevision) fail("OWNER_BETA_CUTOVER_CHANGED");
  if (row.legacy_disabled !== 1 || row.work_live || row.run_live || row.scan_live) fail("OWNER_BETA_LEGACY_NOT_DRAINED");
  return Object.freeze({ canonicalAccountId: OWNER_BETA_CANONICAL_ACCOUNT, cutoverRevision: row.revision, sourceSha: row.source_sha, manifestSha256: row.manifest_sha256, approvedAt: row.approved_at });
}

/** Fixed owner executor. All native reservations/results remain in the broker's
 * canonical support ledger; beta stores schedule/cursor metadata only. No
 * transport, credentials, independent allowance or activation API is provided. */
export function createOwnerBetaScheduler({ betaDb, broker, betaAccountId, releaseSha, manifestSha256, requireBetaSession, discoverUnreadPage, executionEnabled = false, now = Date.now } = {}) {
  if (!betaDb?.prepare || !betaDb?.batch || !/^acct_[A-Za-z0-9_-]{32,64}$/.test(betaAccountId ?? "")
    || typeof requireBetaSession !== "function" || typeof discoverUnreadPage !== "function"
    || typeof executionEnabled !== "boolean"
    || !/^[a-f0-9]{40}$/.test(releaseSha ?? "") || !/^[a-f0-9]{64}$/.test(manifestSha256 ?? "")
    || executionEnabled && (typeof broker?.assertSchedulerAuthority !== "function" || typeof broker?.createScheduledNativeRun !== "function")) throw new Error("OWNER_BETA_SCHEDULER_DEPENDENCY_INVALID");
  const clock = () => { const value = now(); if (!Number.isSafeInteger(value) || value < 0 || value > 4_102_358_400_000) fail("OWNER_BETA_TIME_INVALID", 500); return value; };
  const stamp = () => new Date(clock()).toISOString();
  const first = (sql, ...args) => betaDb.prepare(sql).bind(...args).first();
  const run = (sql, ...args) => betaDb.prepare(sql).bind(...args).run();
  const schedule = () => first("SELECT * FROM owner_beta_schedules WHERE beta_account_id=?", betaAccountId);

  async function session({ requireConsent = true } = {}) {
    const proof = await requireBetaSession();
    if (!proof || !/^[A-Za-z0-9_-]{43}$/.test(proof.id ?? "") || proof.betaAccountId !== betaAccountId || proof.origin !== ORIGIN
      || !ID.test(proof.subjectId ?? "") || !/^0x[0-9a-fA-F]{40}$/.test(proof.walletAddress ?? "")) fail("OWNER_BETA_SESSION_REQUIRED", 401);
    const row = await first(`SELECT s.id FROM sessions s JOIN accounts a ON a.id=s.account_id
      WHERE s.id=? AND s.account_id=? AND s.origin=? AND s.unetwork_subject=? AND lower(s.wallet_address)=?
      AND s.expires_at>? AND s.access_expires_at>? AND a.status='active'
      AND a.unetwork_subject=s.unetwork_subject AND a.wallet_address=lower(s.wallet_address)
      AND EXISTS(SELECT 1 FROM organization_members m WHERE m.account_id=a.id AND m.subject_id=s.unetwork_subject AND m.wallet_address=lower(s.wallet_address) AND m.role='owner')`,
    proof.id, betaAccountId, ORIGIN, proof.subjectId, proof.walletAddress.toLowerCase(), clock(), clock() + 30_000);
    if (!row) fail("OWNER_BETA_SESSION_REQUIRED", 401);
    const receipt = await first("SELECT * FROM account_acceptance WHERE account_id=? AND subject_id=?", betaAccountId, proof.subjectId);
    if (requireConsent) {
      if (!receipt || receipt.terms_version !== ACCOUNT_DISCLOSURE.termsVersion || receipt.privacy_version !== ACCOUNT_DISCLOSURE.privacyVersion
        || receipt.google_version !== ACCOUNT_DISCLOSURE.googleVersion || !receipt.accepted_at || !UUID.test(receipt.revision)) fail("OWNER_BETA_TERMS_REQUIRED", 403);
      const affirmative = await first("SELECT id FROM account_acceptance_events WHERE account_id=? AND subject_id=? AND terms_version=? AND privacy_version=? AND google_version=? AND action IN ('accept_terms','accept_google') AND recorded_at<=? LIMIT 1", betaAccountId, proof.subjectId, ACCOUNT_DISCLOSURE.termsVersion, ACCOUNT_DISCLOSURE.privacyVersion, ACCOUNT_DISCLOSURE.googleVersion, receipt.updated_at);
      if (!affirmative) fail("OWNER_BETA_TERMS_REQUIRED", 403);
    }
    return { proof, receipt };
  }

  async function authority(proof, expectedRevision = null) {
    if (expectedRevision !== null && !UUID.test(expectedRevision ?? "")) fail("OWNER_BETA_CUTOVER_REQUIRED");
    const result = await broker.assertSchedulerAuthority(proof, { releaseSha, manifestSha256 });
    if (result?.canonicalAccountId !== OWNER_BETA_CANONICAL_ACCOUNT || !UUID.test(result?.cutoverRevision ?? "")
      || !UUID.test(result?.lunaSettingsRevision ?? "") || result.sourceSha !== releaseSha || result.manifestSha256 !== manifestSha256) fail("OWNER_BETA_CUTOVER_REQUIRED");
    if (expectedRevision !== null && result.cutoverRevision !== expectedRevision) fail("OWNER_BETA_CUTOVER_CHANGED");
    return result;
  }

  function storedCutoverRevision(row) {
    if (row?.enabled === 1 && !UUID.test(row.cutover_revision ?? "")) fail("OWNER_BETA_CUTOVER_REQUIRED");
    return row?.enabled === 1 ? row.cutover_revision : null;
  }
  function requireFreshOptIn(row, auth) {
    const optedInAt = Date.parse(row?.updated_at ?? "");
    const approvedAt = Date.parse(auth?.approvedAt ?? "");
    if (!Number.isFinite(optedInAt) || !Number.isFinite(approvedAt) || optedInAt <= approvedAt) fail("OWNER_BETA_CUTOVER_REAUTH_REQUIRED");
  }

  function present(row) {
    return { enabled: row?.enabled === 1, revision: row?.revision ?? null, executionContext: "owner-beta-native",
      nextMessageRun: row?.enabled === 1 ? [nextCentralSchedule(clock(), 8), nextCentralSchedule(clock(), 20)].sort()[0] : null,
      scheduleTimezone: "America/Chicago" };
  }
  async function status() {
    const row = await schedule();
    try {
      const { proof, receipt } = await session();
      if (!executionEnabled) fail("OWNER_BETA_SCHEDULER_DISABLED");
      const auth = await authority(proof, storedCutoverRevision(row));
      if (row?.enabled === 1 && proof.id !== row.session_id) fail("OWNER_BETA_SESSION_CHANGED", 401);
      if (row?.enabled === 1 && receipt.revision !== row.acceptance_revision) fail("OWNER_BETA_TERMS_CHANGED", 403);
      if (row?.enabled === 1) requireFreshOptIn(row, auth);
      return { ...present(row), executionAvailable: true, executionGateCode: null, cutoverRevision: auth.cutoverRevision };
    } catch (cause) { return { ...present(row), nextMessageRun: null, executionAvailable: false, executionGateCode: safeCode(cause) }; }
  }

  async function setSchedule(command) {
    if (!command || Object.keys(command).length !== 3 || Object.keys(command).some(key => !["enabled", "expectedRevision", "mutationId"].includes(key))
      || typeof command.enabled !== "boolean" || command.expectedRevision !== null && !UUID.test(command.expectedRevision ?? "") || !UUID.test(command.mutationId ?? "")) fail("OWNER_BETA_SCHEDULE_INVALID", 400);
    if (command.enabled && !executionEnabled) fail("OWNER_BETA_SCHEDULER_DISABLED");
    const { proof, receipt } = await session({ requireConsent: command.enabled });
    const old = await schedule();
    if (!command.enabled && !old) return present(null);
    if (old?.mutation_id === command.mutationId && old.previous_revision === command.expectedRevision) {
      if (old.enabled !== Number(command.enabled)) fail("OWNER_BETA_MUTATION_CONFLICT");
      return present(old);
    }
    if ((old?.revision ?? null) !== command.expectedRevision) fail("OWNER_BETA_SCHEDULE_CHANGED");
    const auth = command.enabled ? await authority(proof) : null;
    const updatedAt = stamp();
    if (command.enabled) requireFreshOptIn({ updated_at: updatedAt }, auth);
    const revision = crypto.randomUUID();
    const acceptance = command.enabled ? receipt.revision : old.acceptance_revision;
    // The session and exact consent are checked in the same DB transaction as
    // the opt-in, so logout/reacceptance cannot race into an enabled schedule.
    const fence = `EXISTS(SELECT 1 FROM sessions s JOIN accounts a ON a.id=s.account_id WHERE s.id=? AND s.account_id=? AND s.origin=? AND s.unetwork_subject=? AND lower(s.wallet_address)=? AND s.expires_at>? AND s.access_expires_at>? AND a.status='active'
      AND a.unetwork_subject=s.unetwork_subject AND a.wallet_address=lower(s.wallet_address)
      AND EXISTS(SELECT 1 FROM organization_members m WHERE m.account_id=a.id AND m.subject_id=s.unetwork_subject AND m.wallet_address=lower(s.wallet_address) AND m.role='owner'))`;
    const values = [proof.id, betaAccountId, ORIGIN, proof.subjectId, proof.walletAddress.toLowerCase(), clock(), clock() + 30_000];
    const consentFence = command.enabled ? " AND EXISTS(SELECT 1 FROM account_acceptance WHERE account_id=? AND subject_id=? AND revision=?)" : "";
    if (command.enabled) values.push(betaAccountId, proof.subjectId, acceptance);
    const write = old
      ? betaDb.prepare(`UPDATE owner_beta_schedules SET enabled=?,session_id=?,revision=?,previous_revision=?,mutation_id=?,acceptance_revision=?,cutover_revision=?,updated_at=? WHERE beta_account_id=? AND revision=? AND ${fence}${consentFence}`).bind(Number(command.enabled), command.enabled ? proof.id : old.session_id, revision, old.revision, command.mutationId, acceptance, auth?.cutoverRevision ?? null, updatedAt, betaAccountId, old.revision, ...values)
      : betaDb.prepare(`INSERT INTO owner_beta_schedules(beta_account_id,canonical_account_id,subject_id,session_id,origin,enabled,revision,previous_revision,mutation_id,acceptance_revision,cutover_revision,updated_at) SELECT ?,?,?,?,?,1,?,NULL,?,?,?,? WHERE ${fence}${consentFence}`).bind(betaAccountId, OWNER_BETA_CANONICAL_ACCOUNT, proof.subjectId, proof.id, ORIGIN, revision, command.mutationId, acceptance, auth.cutoverRevision, updatedAt, ...values);
    await betaDb.batch([write]);
    const landed = await schedule();
    if (landed?.revision !== revision) fail("OWNER_BETA_SCHEDULE_CHANGED");
    return present(landed);
  }

  async function guard(row) {
    const current = await schedule();
    if (!current?.enabled || current.revision !== row.revision) fail("OWNER_BETA_SCHEDULE_CHANGED");
    const { proof, receipt } = await session();
    if (proof.id !== row.session_id) fail("OWNER_BETA_SESSION_CHANGED", 401);
    if (proof.subjectId !== row.subject_id || receipt.revision !== row.acceptance_revision) fail("OWNER_BETA_TERMS_CHANGED", 403);
    const auth = await authority(proof, storedCutoverRevision(row));
    requireFreshOptIn(row, auth);
    return { proof, receipt, auth };
  }

  async function keyFor(candidate) {
    const bytes = new TextEncoder().encode(JSON.stringify([OWNER_BETA_CANONICAL_ACCOUNT, candidate.licenseId, candidate.conversationId, candidate.latestMessageId]));
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return "owner-beta-v1:" + Array.from(digest, value => value.toString(16).padStart(2, "0")).join("");
  }

  async function tick({ scheduledTime = clock() } = {}) {
    if (!Number.isSafeInteger(scheduledTime) || Math.abs(scheduledTime - clock()) > 15 * 60_000) fail("OWNER_BETA_TICK_INVALID", 400);
    if (!executionEnabled) return { state: "disabled", processed: 0 };
    const row = await schedule();
    if (!row?.enabled) return { state: "disabled", processed: 0 };
    await guard(row);
    // Expired leases resume via the SAME canonical native idempotency key.
    // An uncertain reserved run never gets a second allowance or model call.
    await run("UPDATE owner_beta_schedule_slots SET state='paused',claim_token=NULL,claim_expires_at=NULL,error_code='OWNER_BETA_SLOT_INTERRUPTED' WHERE beta_account_id=? AND state='running' AND claim_expires_at<=?", betaAccountId, clock());
    let slot = await first("SELECT * FROM owner_beta_schedule_slots WHERE beta_account_id=? AND schedule_revision=? AND state IN ('pending','paused') ORDER BY created_at,slot_key LIMIT 1", betaAccountId, row.revision);
    if (!slot) {
      const due = dueCentralScheduleSlot(scheduledTime);
      if (!due) return { state: "not_due", processed: 0 };
      await run("INSERT OR IGNORE INTO owner_beta_schedule_slots(beta_account_id,slot_key,schedule_revision,state,created_at,updated_at) SELECT ?,?,?,'pending',?,? WHERE EXISTS(SELECT 1 FROM owner_beta_schedules WHERE beta_account_id=? AND enabled=1 AND revision=?)", betaAccountId, due.messageScheduleKey, row.revision, stamp(), stamp(), betaAccountId, row.revision);
      slot = await first("SELECT * FROM owner_beta_schedule_slots WHERE beta_account_id=? AND slot_key=?", betaAccountId, due.messageScheduleKey);
      if (!slot || slot.schedule_revision !== row.revision || ["completed", "partial", "failed"].includes(slot.state)) return { state: slot?.state ?? "not_due", processed: 0 };
    }
    const token = crypto.randomUUID();
    const claimed = await run(`UPDATE owner_beta_schedule_slots SET state='running',claim_token=?,claim_expires_at=?,updated_at=? WHERE beta_account_id=? AND slot_key=? AND state IN ('pending','paused')
      AND NOT EXISTS(SELECT 1 FROM owner_beta_schedule_slots WHERE beta_account_id=? AND state='running')
      AND EXISTS(SELECT 1 FROM owner_beta_schedules WHERE beta_account_id=? AND enabled=1 AND revision=?)`, token, clock() + LEASE_MS, stamp(), betaAccountId, slot.slot_key, betaAccountId, betaAccountId, row.revision);
    if (claimed.meta.changes !== 1) return { state: "busy", processed: 0 };
    const update = async (state, candidates, results, cursor, complete, code = null) => {
      const changed = await run("UPDATE owner_beta_schedule_slots SET state=?,pending_candidates=?,results=?,processed_count=?,cursor=?,discovery_complete=?,error_code=?,claim_token=NULL,claim_expires_at=NULL,updated_at=? WHERE beta_account_id=? AND slot_key=? AND claim_token=? AND state='running'", state, JSON.stringify(candidates), JSON.stringify(results), results.length, cursor, Number(complete), code, stamp(), betaAccountId, slot.slot_key, token);
      if (changed.meta.changes !== 1) fail("OWNER_BETA_SLOT_CLAIM_LOST");
      return { state, slotKey: slot.slot_key, processed: results.length, errorCode: code };
    };
    let candidates, results;
    try {
      candidates = JSON.parse(slot.pending_candidates); results = JSON.parse(slot.results);
      if (!Array.isArray(candidates) || candidates.length > 4 || candidates.some(candidate => !candidate || !ID.test(candidate.licenseId ?? "") || !ID.test(candidate.conversationId ?? "") || !ID.test(candidate.latestMessageId ?? ""))
        || !Array.isArray(results) || results.length > 24 || results.some(result => !UUID.test(result?.runId ?? "") || !["generated", "no_reply", "unavailable"].includes(result?.availability))) throw new Error("Invalid slot metadata");
    } catch {
      // Preserve unknown rows for review. Never infer lost work from malformed
      // metadata, restart it, or fabricate a replacement reservation.
      await run("UPDATE owner_beta_schedule_slots SET state='failed',error_code='OWNER_BETA_SLOT_METADATA_INVALID',claim_token=NULL,claim_expires_at=NULL WHERE beta_account_id=? AND slot_key=? AND claim_token=?", betaAccountId, slot.slot_key, token);
      return { state: "failed", slotKey: slot.slot_key, processed: 0, errorCode: "OWNER_BETA_SLOT_METADATA_INVALID" };
    }
    let cursor = slot.cursor, complete = slot.discovery_complete === 1;
    try {
      let checked = await guard(row);
      if (!candidates.length && !complete) {
        const page = await discoverUnreadPage(checked.proof, cursor);
        if (!page || !Array.isArray(page.candidates) || page.candidates.length > 4 || !["complete", "partial"].includes(page.coverage)
          || (page.nextCursor !== null && !ID.test(page.nextCursor ?? "")) || page.coverage === "complete" && page.nextCursor !== null
          || page.coverage === "partial" && (!page.nextCursor || page.nextCursor === cursor)) fail("OWNER_BETA_DISCOVERY_INCOMPLETE", 503);
        candidates = page.candidates.map(candidate => {
          if (!candidate || !ID.test(candidate.licenseId ?? "") || !ID.test(candidate.conversationId ?? "") || !ID.test(candidate.latestMessageId ?? "")) fail("OWNER_BETA_CANDIDATE_INVALID", 503);
          return { licenseId: candidate.licenseId, conversationId: candidate.conversationId, latestMessageId: candidate.latestMessageId };
        });
        cursor = page.nextCursor; complete = page.coverage === "complete";
        // Land cursor/input BEFORE calling the canonical native executor.
        const saved = await run("UPDATE owner_beta_schedule_slots SET pending_candidates=?,cursor=?,discovery_complete=?,updated_at=? WHERE beta_account_id=? AND slot_key=? AND claim_token=? AND state='running'", JSON.stringify(candidates), cursor, Number(complete), stamp(), betaAccountId, slot.slot_key, token);
        if (saved.meta.changes !== 1) fail("OWNER_BETA_SLOT_CLAIM_LOST");
      }
      if (results.length >= 24) return update("partial", candidates, results, cursor, complete, "OWNER_BETA_SLOT_LIMIT");
      if (!candidates.length) return update(complete ? "completed" : "pending", candidates, results, cursor, complete);
      checked = await guard(row);
      const candidate = candidates[0];
      const renewal = await run("UPDATE owner_beta_schedule_slots SET claim_expires_at=? WHERE beta_account_id=? AND slot_key=? AND claim_token=? AND state='running' AND claim_expires_at>?", clock() + LEASE_MS, betaAccountId, slot.slot_key, token, clock());
      if (renewal.meta.changes !== 1) fail("OWNER_BETA_SLOT_CLAIM_LOST");
      const native = await broker.createScheduledNativeRun(checked.proof, { licenseId: candidate.licenseId, conversationId: candidate.conversationId, expectedLatestMessageId: candidate.latestMessageId,
        idempotencyKey: await keyFor(candidate), cutoverRevision: checked.auth.cutoverRevision, releaseSha, manifestSha256 });
      await guard(row);
      if (!native || !UUID.test(native.runId ?? "") || !["generated", "no_reply", "unavailable"].includes(native.availability)) fail("OWNER_BETA_NATIVE_RESULT_INVALID", 503);
      if (native.reason === "RUN_IN_PROGRESS") return update("paused", candidates, results, cursor, complete, "OWNER_BETA_NATIVE_IN_PROGRESS");
      // Metadata only: private draft/evidence never gets mirrored into beta.
      results.push({ runId: native.runId, availability: native.availability });
      candidates.shift();
      return update(!candidates.length && complete ? "completed" : "pending", candidates, results, cursor, complete);
    } catch (cause) {
      if (safeCode(cause) === "OWNER_BETA_SLOT_CLAIM_LOST") throw cause;
      return update("paused", candidates, results, cursor, complete, safeCode(cause));
    }
  }
  return Object.freeze({ status, setSchedule, tick });
}
