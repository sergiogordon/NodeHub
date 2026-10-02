const iso = value => typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value)) ? value : null;
const KYC_STATES = new Set(["pending", "verified", "approved", "rejected", "failed", "not_started", "in_review", "review", "blocked", "unverified", "in_progress", "complete", "completed", "none"]);

export function unknownSupportFact(reason = "NOT_EXPOSED_FOR_ULO") {
  return { state: "unknown", value: null, reason };
}

export function projectSupportKyc(raw) {
  if (raw === null) return null;
  const status = typeof raw.status === "string" && KYC_STATES.has(raw.status.toLowerCase()) ? raw.status.toLowerCase() : null;
  return { status, isVerified: typeof raw.isVerified === "boolean" ? raw.isVerified : null, isBlocked: typeof raw.isBlocked === "boolean" ? raw.isBlocked : null, updatedAt: iso(raw.updatedAt), verifiedAt: iso(raw.verifiedAt) };
}

export function projectSupportWithdrawals(rows) {
  return rows.map(row => {
    if (!iso(row.createdAt) || row.completedAt && !iso(row.completedAt) || row.failedAt && !iso(row.failedAt) || !Number.isSafeInteger(row.amountMicros) || row.amountMicros < 0) throw new Error("SUPPORT_WITHDRAWALS_INVALID");
    return { amountMicros: String(row.amountMicros), requestedAt: row.createdAt, completedAt: iso(row.completedAt), failedAt: iso(row.failedAt), status: row.completedAt ? "completed" : row.failedAt ? "failed" : "pending" };
  }).sort((a, b) => Date.parse(b.requestedAt) - Date.parse(a.requestedAt));
}

export function supportDataPacket(data) {
  if (!data) return null;
  // Owner KYC and withdrawals are useful in the operator view, but cannot
  // establish anything about this ULO. Keep those private owner values out of
  // model context, rather than relying on a prompt to prevent misattribution.
  return { dailyLicense: data.dailyLicense, ulo: data.ulo, ownershipNote: "Daily reward aggregate belongs to the authenticated UNO-side license view; it is not total license rewards or ULO earnings. License-day rows are not attributed to this conversation participant or lease. Task buckets are recorded categories, not current task inventory." };
}
