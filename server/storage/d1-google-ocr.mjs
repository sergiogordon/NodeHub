const fail = (code, status = 429) =>
  Object.assign(new Error(code), { code, status });
/** One INSERT checks both budgets atomically across requests, tenants and isolates.
 * Reservations never refill/refund: uncertain dispatches consume the full bound. */
export function createD1GoogleOCRStore({ db } = {}) {
  if (!db?.prepare) throw fail("OCR_STORAGE_UNAVAILABLE", 503);
  return {
    async usage(project, tenant) {
      return await db
        .prepare(
          "SELECT coalesce(sum(units),0) AS units,coalesce(sum(reserved_micros),0) AS reservedMicros FROM luna_ocr_reservations WHERE project_id=? AND tenant_id=?",
        )
        .bind(project, tenant)
        .first();
    },
    async reserve({
      project,
      tenant,
      attempt,
      digest,
      units,
      rateMicros,
      globalUnits,
      globalMicros,
      tenantUnits,
      tenantMicros,
    }) {
      const cost = units * rateMicros;
      const result = await db
        .prepare(
          "INSERT INTO luna_ocr_reservations(project_id,tenant_id,attempt_id,input_digest,units,reserved_micros,phase,created_at) SELECT ?,?,?,?,?,?,'reserved',? WHERE (SELECT coalesce(sum(units),0) FROM luna_ocr_reservations WHERE project_id=?) + ? <= ? AND (SELECT coalesce(sum(reserved_micros),0) FROM luna_ocr_reservations WHERE project_id=?) + ? <= ? AND (SELECT coalesce(sum(units),0) FROM luna_ocr_reservations WHERE project_id=? AND tenant_id=?) + ? <= ? AND (SELECT coalesce(sum(reserved_micros),0) FROM luna_ocr_reservations WHERE project_id=? AND tenant_id=?) + ? <= ? ON CONFLICT DO NOTHING",
        )
        .bind(
          project,
          tenant,
          attempt,
          digest,
          units,
          cost,
          new Date().toISOString(),
          project,
          units,
          globalUnits,
          project,
          cost,
          globalMicros,
          project,
          tenant,
          units,
          tenantUnits,
          project,
          tenant,
          cost,
          tenantMicros,
        )
        .run();
      const row = await db
        .prepare(
          "SELECT units,reserved_micros,phase,input_digest FROM luna_ocr_reservations WHERE project_id=? AND tenant_id=? AND attempt_id=?",
        )
        .bind(project, tenant, attempt)
        .first();
      if (!row) throw fail("OCR_BUDGET_EXHAUSTED");
      if (
        row.units !== units ||
        row.reserved_micros !== cost ||
        row.input_digest !== digest
      )
        throw fail("OCR_ATTEMPT_CHANGED", 409);
      if (!result.meta?.changes && row.phase !== "reserved")
        throw fail("OCR_ATTEMPT_UNCERTAIN", 409);
    },
    async dispatch(project, tenant, attempt, guard, caps) {
      if (!guard?.acceptance?.revision || !guard.acceptance.actor) throw fail("ACCOUNT_GOOGLE_ACCEPTANCE_REQUIRED", 403);
      if (!/^[A-Za-z0-9_-]{43}$/.test(guard.sessionId ?? "")) throw fail("SIGN_IN_REQUIRED", 401);
      if (!guard?.revision) throw fail("OCR_LEASE_CHANGED", 409);
      if (
        !caps ||
        ![
          caps.globalUnits,
          caps.globalMicros,
          caps.tenantUnits,
          caps.tenantMicros,
        ].every((n) => Number.isSafeInteger(n) && n > 0)
      )
        throw fail("OCR_BUDGET_EXHAUSTED");
      const clause = guard.guide
        ? "EXISTS(SELECT 1 FROM luna_guide_jobs WHERE tenant_id=? AND id=? AND revision=?)"
        : "EXISTS(SELECT 1 FROM luna_knowledge WHERE tenant_id=? AND revision=?)";
      const result = await db
        .prepare(
          "UPDATE luna_ocr_reservations SET phase='dispatched',dispatch_acceptance_json=? WHERE project_id=? AND tenant_id=? AND attempt_id=? AND phase='reserved' AND " +
            clause +
            " AND EXISTS(SELECT 1 FROM account_acceptance WHERE account_id=? AND subject_id=? AND revision=? AND terms_version=? AND privacy_version=? AND google_version=? AND google_decision='accepted')" +
            " AND EXISTS(SELECT 1 FROM sessions s JOIN accounts a ON a.id=s.account_id WHERE s.id=? AND s.account_id=? AND s.unetwork_subject=? AND s.expires_at>? AND s.access_expires_at>? AND a.status='active' AND a.unetwork_subject=? AND a.wallet_address=lower(s.wallet_address))" +
            " AND (SELECT coalesce(sum(units),0) FROM luna_ocr_reservations WHERE project_id=?) <= ? AND (SELECT coalesce(sum(reserved_micros),0) FROM luna_ocr_reservations WHERE project_id=?) <= ? AND (SELECT coalesce(sum(units),0) FROM luna_ocr_reservations WHERE project_id=? AND tenant_id=?) <= ? AND (SELECT coalesce(sum(reserved_micros),0) FROM luna_ocr_reservations WHERE project_id=? AND tenant_id=?) <= ?",
        )
        .bind(
          JSON.stringify(guard.acceptance),
          project,
          tenant,
          attempt,
          tenant,
          ...(guard.guide ? [guard.id] : []),
          guard.revision,
          tenant, guard.acceptance.actor, guard.acceptance.revision, guard.acceptance.termsVersion, guard.acceptance.privacyVersion, guard.acceptance.googleVersion,
          guard.sessionId, tenant, guard.acceptance.actor, Date.now(), Date.now(), guard.acceptance.actor,
          project,
          caps.globalUnits,
          project,
          caps.globalMicros,
          project,
          tenant,
          caps.tenantUnits,
          project,
          tenant,
          caps.tenantMicros,
        )
        .run();
      if (result.meta?.changes !== 1) throw fail("OCR_ATTEMPT_UNCERTAIN", 409);
    },
    async complete(project, tenant, attempt, units) {
      await db
        .prepare(
          "UPDATE luna_ocr_reservations SET phase='completed',completed_units=? WHERE project_id=? AND tenant_id=? AND attempt_id=? AND phase='dispatched'",
        )
        .bind(units, project, tenant, attempt)
        .run();
    },
  };
}
