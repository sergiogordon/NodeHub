/**
 * What "inactive" means, and what counts as proof of it. Pure functions: no
 * clock, no storage, no provider.
 *
 * Three independent signals are measured for a window of N days:
 *   uptime   uNetwork reports no positive uptime on any day of the window
 *   rewards  uNetwork reports no reward on any day of the window
 *   checkin  the device's last successful check-in is older than the window, or never
 *
 * Silence is not proof. A day uNetwork returns no row for is unknown, so a
 * license is only called inactive when its days were observed, or when a second
 * source uNetwork keeps separately agrees.
 */
export const DAY_MS = 86_400_000;
export const DEFINITIONS = Object.freeze({
  all_three: Object.freeze({ label: "no uptime, no rewards and no check-in", test: s => s.uptime && s.rewards && s.checkin }),
  uptime_and_rewards: Object.freeze({ label: "no uptime and no rewards", test: s => s.uptime && s.rewards }),
  rewards_only: Object.freeze({ label: "no rewards, even if online", caution: "A license that is online but not earning counts as inactive.", test: s => s.rewards }),
  uptime_only: Object.freeze({ label: "no uptime, even if it earned", caution: "A license that earned rewards counts as inactive.", test: s => s.uptime }),
  either: Object.freeze({ label: "either no uptime or no rewards", caution: "One of the two is enough: a license that is online or earning can count as inactive.", test: s => s.uptime || s.rewards }),
});
export const WINDOW_DAYS = Object.freeze([30, 60, 90, 120, 180]);
/** The share of days that must be observed before days alone are proof. */
const OBSERVED_SHARE = 0.8;
/** Rows returned for a known-active license must reach this close to the window's first day. */
const CONTROL_SLACK_DAYS = 3;
export const CONTROL_MIN = 2;

export const utcDay = ms => new Date(ms).toISOString().slice(0, 10);
export function reviewWindow(asOf, windowDays) {
  const today = Math.floor(asOf / DAY_MS) * DAY_MS;
  return Object.freeze({ since: utcDay(today - (windowDays - 1) * DAY_MS), until: utcDay(today), cutoffMs: asOf - windowDays * DAY_MS, days: windowDays });
}

/** A provider instant with an explicit zone, or null. `invalid` is a value that could not be read. */
export function instant(value) {
  if (value === null || value === undefined || value === "") return { ms: null, invalid: false };
  const ms = typeof value === "string" && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? { ms, invalid: false } : { ms: null, invalid: true };
}
const micros = value => typeof value === "number" ? Number.isFinite(value) ? BigInt(Math.round(value)) : null : typeof value === "string" && /^-?\d{1,128}$/.test(value) ? BigInt(value) : null;

/** Signals the account-wide reads can already rule out. True means "could be inactive". */
export function surveySignals(row, win) {
  const month = micros(row.earned30dMicros);
  return { uptime: row.uptime7d === null || row.uptime7d === 0, rewards: month !== null && month <= 0n, checkin: !row.checkinInvalid && (row.checkinMs === null || row.checkinMs < win.cutoffMs) };
}

/** Daily rows for one license, reduced to counts. */
export function summarizeHistory(rows, win) {
  let positiveDays = 0, zeroDays = 0, earned = 0n, unreadable = false, first = null;
  for (const row of rows) {
    if (row.date < win.since || row.date > win.until) continue;
    if (first === null || row.date < first) first = row.date;
    const amount = micros(row.amountMicros);
    if (amount === null) unreadable = true; else if (amount > 0n) earned += amount;
    if (typeof row.uptime === "number") { if (row.uptime > 0) positiveDays += 1; else zeroDays += 1; }
  }
  return { daysRequested: win.days, daysObserved: positiveDays + zeroDays, positiveDays, zeroDays, earnedMicros: String(earned), firstDay: first, unreadable };
}

/**
 * How far back uNetwork really answers, measured on licenses known to have been
 * active earlier. Without this, a short history would read as months of zeros.
 */
export function provenHistory(controls, win) {
  const days = controls.filter(item => item.history && item.history.firstDay !== null).map(item => item.history.firstDay).sort();
  if (days.length < CONTROL_MIN) return { proven: false, reason: "history_controls_unavailable", since: null, days: null, controls: controls.length };
  // The second-furthest reach, so one odd license cannot vouch for the window alone.
  const reach = days[CONTROL_MIN - 1];
  const limit = utcDay(Date.parse(`${win.since}T00:00:00Z`) + CONTROL_SLACK_DAYS * DAY_MS);
  const reachDays = Math.round((Date.parse(`${win.until}T00:00:00Z`) - Date.parse(`${reach}T00:00:00Z`)) / DAY_MS) + 1;
  return { proven: reach <= limit, reason: reach <= limit ? null : "history_window_unproven", since: reach, days: reachDays, controls: days.length };
}

export const HOLDS = Object.freeze({
  license_pass_lease: "Issued through License Pass", license_pass_status_unknown: "License Pass status could not be read",
  early_match_claim_paid_or_qualified: "Early Match claim paid or qualified", early_match_claim_open: "Early Match claim open",
  early_match_claim_needs_review: "Early Match claim in review", claim_status_unknown: "Claim status unknown",
  not_leased: "No current lease", already_ended: "Lease already ended", lease_start_unknown: "Lease start unknown", lease_too_recent: "Leased for less than the window",
  lease_details_unavailable: "Lease details unavailable", checkin_unreadable: "Last check-in unreadable", evidence_insufficient: "Not enough data to be sure", evidence_conflict: "Sources disagree",
  upstream_error: "uNetwork could not be read", not_found: "Not in the account", not_inactive: "Active by the chosen rule", prior_attempt_unresolved: "An earlier revoke is unresolved",
  prior_attempt_unknown: "Earlier revokes could not be checked", lease_changed: "Leased to someone else since the report", activity_resumed: "Became active since the report",
});
const CLAIM_HOLD = Object.freeze({ paid_or_qualified: "early_match_claim_paid_or_qualified", open: "early_match_claim_open", needs_review: "early_match_claim_needs_review" });
export const claimHold = status => status === "none" || status === "rejected_only" ? null : CLAIM_HOLD[status] ?? "claim_status_unknown";

/** A hold that needs no further reads, from the account-wide pass. */
export function earlyHold({ claim, licensePass, checkinInvalid }) {
  if (licensePass === null) return "license_pass_status_unknown";
  if (licensePass) return "license_pass_lease";
  return claimHold(claim) ?? (checkinInvalid ? "checkin_unreadable" : null);
}

export function leaseHold({ lease, leaseFrom, win, nowMs }) {
  if (lease === null) return { hold: "not_leased", startMs: null, endMs: null };
  const end = instant(lease.endAt), start = instant(lease.startAt).ms ?? instant(leaseFrom).ms;
  if (typeof lease.leaseCode !== "string" || !lease.leaseCode || end.ms === null) return { hold: "lease_details_unavailable", startMs: start, endMs: end.ms };
  if (end.ms <= nowMs) return { hold: "already_ended", startMs: start, endMs: end.ms };
  if (start === null) return { hold: "lease_start_unknown", startMs: null, endMs: end.ms };
  if (start > win.cutoffMs) return { hold: "lease_too_recent", startMs: start, endMs: end.ms };
  return { hold: null, startMs: start, endMs: end.ms };
}

/**
 * The verdict from everything read about one license.
 * `proof`: how the silence was established: observed, corroborated, never_active.
 */
export function judge({ definition, history, checkinMs, lifetimeMicros, win }) {
  if (history.unreadable) return { verdict: "upstream_error", proof: null };
  const signals = { uptime: history.positiveDays === 0, rewards: micros(history.earnedMicros) === 0n, checkin: checkinMs === null || checkinMs < win.cutoffMs };
  if (!DEFINITIONS[definition].test(signals)) return { verdict: "not_inactive", proof: null, signals };
  if (history.daysObserved >= Math.ceil(win.days * OBSERVED_SHARE)) return { verdict: "eligible", proof: "observed", signals };
  // Few or no days reported. A separate record has to say the same thing.
  if (checkinMs !== null) return checkinMs < win.cutoffMs ? { verdict: "eligible", proof: "corroborated", signals } : { verdict: "evidence_insufficient", proof: null, signals };
  const lifetime = micros(lifetimeMicros);
  if (lifetime === null) return { verdict: "evidence_insufficient", proof: null, signals };
  return lifetime <= 0n ? { verdict: "eligible", proof: "never_active", signals } : { verdict: "evidence_conflict", proof: null, signals };
}
