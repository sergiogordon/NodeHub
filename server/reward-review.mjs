import { ProviderError } from "./provider-http.mjs";

export const REWARD_REVIEW_TIME_ZONE = "America/Chicago";
export const REWARD_REVIEW_DEFAULT_UPTIME_BASIS_POINTS = 9000;
export const REWARD_REVIEW_DEFAULT_REWARD_MICROS = "10000";
export const REWARD_REVIEW_PROVIDER_GATE_CODE = "REWARD_PROVIDER_RECORD_SEMANTICS_UNVERIFIED";

// The source-observed response has uptime, sumMicros and a date, but the
// repository's provider audit still marks owner-share and pending-reward
// semantics unresolved. Scheduling is deliberately gated until that evidence
// is promoted into the reviewed provider contract.
export const REWARD_REVIEW_PROVIDER_SEMANTICS_VERIFIED = false;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MICROS = /^-?\d{1,15}$/;
const MAX_TEXT = 8000;

function dateAtUtcDay(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new ProviderError("REWARD_REVIEW_DATE_INVALID", 400);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

export function previousUtcDay(value = Date.now()) {
  const date = dateAtUtcDay(value);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

export function rewardReviewDateWindow(reportingDate) {
  if (typeof reportingDate !== "string" || !DATE.test(reportingDate)) throw new ProviderError("REWARD_REVIEW_DATE_INVALID", 400);
  const day = dateAtUtcDay(`${reportingDate}T00:00:00.000Z`);
  if (day.toISOString().slice(0, 10) !== reportingDate) throw new ProviderError("REWARD_REVIEW_DATE_INVALID", 400);
  return Object.freeze(Array.from({ length: 4 }, (_, index) => {
    const current = new Date(day);
    current.setUTCDate(current.getUTCDate() - (3 - index));
    return current.toISOString().slice(0, 10);
  }));
}

export function missedRewardDates(now = Date.now(), count = 7) {
  if (!Number.isSafeInteger(count) || count < 1 || count > 7) throw new ProviderError("REWARD_REVIEW_CATCHUP_RANGE_INVALID", 400);
  const today = dateAtUtcDay(now);
  return Object.freeze(Array.from({ length: count }, (_, index) => {
    const day = new Date(today);
    day.setUTCDate(day.getUTCDate() - count + index);
    return day.toISOString().slice(0, 10);
  }));
}

function centralParts(value) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: REWARD_REVIEW_TIME_ZONE,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(value));
  return Object.fromEntries(parts.filter(part => part.type !== "literal").map(part => [part.type, part.value]));
}

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

/** Cron runs every 15 minutes; a slot key makes delayed or duplicate ticks idempotent. */
export function dueCentralScheduleSlot(value = Date.now()) {
  const parts = centralParts(value);
  const hour = Number(parts.hour);
  if (![8, 20].includes(hour)) return null;
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  return Object.freeze({
    localDate: date,
    localHour: hour,
    rewardScheduleKey: hour === 8 ? `daily-reward:${date}` : null,
    messageScheduleKey: `messages:${date}:${String(hour).padStart(2, "0")}`,
    observedAt: new Date(value).toISOString(),
  });
}

/** ULO reply inbox poll runs on every 15-minute cron tick, independent of 8/20 CT reward slots. */
export function dueUloReplyPollSlot(value = Date.now()) {
  const instant = new Date(value);
  if (!Number.isFinite(instant.getTime())) throw new ProviderError("REWARD_REVIEW_TIME_INVALID", 400);
  const parts = centralParts(instant);
  const bucket = Math.floor(instant.getTime() / FIFTEEN_MINUTES_MS);
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  return Object.freeze({
    localDate: date,
    uloReplyScheduleKey: `ulo-reply:${bucket}`,
    observedAt: instant.toISOString(),
  });
}

export function nextCentralSchedule(value = Date.now(), hour = 8) {
  if (![8, 20].includes(hour)) throw new ProviderError("REWARD_REVIEW_SCHEDULE_INVALID", 400);
  const now = new Date(value);
  if (!Number.isFinite(now.getTime())) throw new ProviderError("REWARD_REVIEW_TIME_INVALID", 400);
  const current = centralParts(now);
  const date = new Date(`${current.year}-${current.month}-${current.day}T12:00:00.000Z`);
  for (let offset = 0; offset <= 2; offset += 1) {
    const candidateDate = new Date(date);
    candidateDate.setUTCDate(candidateDate.getUTCDate() + offset);
    const labelParts = centralParts(candidateDate);
    const label = labelParts.year + "-" + labelParts.month + "-" + labelParts.day;
    // Resolve the requested local clock time through the IANA zone so Central
    // daylight-saving transitions change UTC time without moving the schedule.
    const [year, month, day] = label.split("-").map(Number);
    const guess = Date.UTC(year, month - 1, day, hour);
    for (const adjust of [-6, -5]) {
      const instant = guess - adjust * 60 * 60 * 1000;
      const resolved = centralParts(instant);
      if (`${resolved.year}-${resolved.month}-${resolved.day}` === label && Number(resolved.hour) === hour && Number(resolved.minute) === 0 && instant > now.getTime()) return new Date(instant).toISOString();
    }
  }
  throw new ProviderError("REWARD_REVIEW_NEXT_RUN_UNAVAILABLE", 500);
}

function thresholdSettings(settings = {}) {
  const uptimeThresholdBasisPoints = settings.uptimeThresholdBasisPoints ?? REWARD_REVIEW_DEFAULT_UPTIME_BASIS_POINTS;
  const rewardThresholdMicros = String(settings.rewardThresholdMicros ?? REWARD_REVIEW_DEFAULT_REWARD_MICROS);
  if (!Number.isSafeInteger(uptimeThresholdBasisPoints) || uptimeThresholdBasisPoints < 0 || uptimeThresholdBasisPoints > 10000 || !MICROS.test(rewardThresholdMicros) || BigInt(rewardThresholdMicros) < 0n) {
    throw new ProviderError("REWARD_REVIEW_THRESHOLDS_INVALID", 400);
  }
  return { uptimeThresholdBasisPoints, rewardThresholdMicros };
}

/** Compare provider integers before formatting; missing or mismatched rows never become zero. */
export function classifyRewardRecord(record, settings = {}, { openCase = false, semanticsVerified = REWARD_REVIEW_PROVIDER_SEMANTICS_VERIFIED } = {}) {
  if (!semanticsVerified) return Object.freeze({ state: "not_evaluated", reason: REWARD_REVIEW_PROVIDER_GATE_CODE });
  if (!record || typeof record !== "object" || Array.isArray(record)) return Object.freeze({ state: "not_evaluated", reason: "DAILY_RECORD_MISSING" });
  if (typeof record.date !== "string" || !DATE.test(record.date) || record.date !== settings.reportingDate) return Object.freeze({ state: "not_evaluated", reason: "DAILY_DATE_MISMATCH" });
  if (typeof record.uptime !== "number" || !Number.isFinite(record.uptime) || record.uptime < 0 || record.uptime > 1) return Object.freeze({ state: "not_evaluated", reason: "UPTIME_MISSING_OR_INVALID" });
  const amount = String(record.amountMicros ?? record.sumMicros ?? "");
  if (!MICROS.test(amount)) return Object.freeze({ state: "not_evaluated", reason: "OWNER_REWARD_MISSING_OR_INVALID" });
  const { uptimeThresholdBasisPoints, rewardThresholdMicros } = thresholdSettings(settings);
  const highUptime = record.uptime > uptimeThresholdBasisPoints / 10000;
  const belowReward = BigInt(amount) < BigInt(rewardThresholdMicros);
  if (highUptime && belowReward) return Object.freeze({ state: "qualifies", reason: null, amountMicros: amount, uptime: record.uptime });
  if (openCase && highUptime && !belowReward) return Object.freeze({ state: "recovered", reason: null, amountMicros: amount, uptime: record.uptime });
  return Object.freeze({ state: "does_not_qualify", reason: null, amountMicros: amount, uptime: record.uptime });
}

export function microsToUsdExact(value) {
  const text = String(value);
  if (!MICROS.test(text)) throw new ProviderError("REWARD_MICROS_INVALID", 400);
  const amount = BigInt(text);
  const negative = amount < 0n;
  const digits = (negative ? -amount : amount).toString().padStart(7, "0");
  return `${negative ? "-" : ""}${digits.slice(0, -6)}.${digits.slice(-6)}`;
}

export function rewardThresholdLabel(value) {
  const exact = microsToUsdExact(value);
  const [whole, fraction] = exact.split(".");
  const trimmed = fraction.replace(/0+$/, "").padEnd(2, "0");
  return `${whole}.${trimmed}`;
}

export function formatObservedTimeCentral(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "observation time unavailable";
  return new Intl.DateTimeFormat("en-US", { timeZone: REWARD_REVIEW_TIME_ZONE, hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(date);
}

export function buildRewardSupportDraft({ reportingDate, reportingDates = [reportingDate], observedAt, caseCount, settings = {} } = {}) {
  if (typeof reportingDate !== "string" || !DATE.test(reportingDate) || !Number.isSafeInteger(caseCount) || caseCount < 1) throw new ProviderError("REWARD_REVIEW_DRAFT_INPUT_INVALID", 400);
  if (!Array.isArray(reportingDates) || !reportingDates.length || reportingDates.some(date => typeof date !== "string" || !DATE.test(date))) throw new ProviderError("REWARD_REVIEW_DRAFT_INPUT_INVALID", 400);
  const { uptimeThresholdBasisPoints, rewardThresholdMicros } = thresholdSettings(settings);
  const uptimeThreshold = (uptimeThresholdBasisPoints / 100).toLocaleString("en-US", { maximumFractionDigits: 2 });
  const reward = rewardThresholdLabel(rewardThresholdMicros);
  const observed = formatObservedTimeCentral(observedAt);
  const dates = [...new Set(reportingDates)].sort();
  const dateDescription = dates.length === 1 ? `for ${dates[0]}` : `for UTC reporting dates ${dates.join(", ")}`;
  return Object.freeze({
    recipient: "support@unetwork.io",
    subject: `Review requested: high uptime and low owner rewards — ${reportingDate}`,
    body: `Hello Unetwork Support,\nThe attached report lists ${caseCount} licenses with uptime above ${uptimeThreshold}% and reported owner rewards below $${reward} ${dateDescription}, observed at ${observed}.\nPlease review whether task availability, eligibility, reporting delays, or another issue explains these results, and advise whether any action is needed from us. These amounts may still update.`,
  });
}

function csvCell(value) {
  let text = value === null || value === undefined ? "" : String(value);
  // Spreadsheet programs evaluate cells beginning with formula operators. A
  // provider alias or license id is data, never an instruction.
  if (/^[\u0000-\u0020\u007f\uFEFF]*[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function rewardEvidenceCsv(rows = []) {
  if (!Array.isArray(rows)) throw new ProviderError("REWARD_REVIEW_EXPORT_INVALID", 400);
  const columns = ["license_alias", "license_id", "reporting_date_utc", "uptime_percent", "owner_reward_usd_exact", "owner_reward_micros", "uptime_threshold_percent", "owner_earnings_threshold_usd", "first_occurrence_utc", "latest_occurrence_utc", "observed_at_utc", "evidence_state"];
  const lines = [columns.join(",")];
  for (const row of rows) {
    const cells = [row.alias, row.licenseId, row.reportingDate, row.uptime === null || row.uptime === undefined ? "" : (row.uptime * 100).toFixed(2), row.ownerRewardMicros === null || row.ownerRewardMicros === undefined ? "" : microsToUsdExact(row.ownerRewardMicros), row.ownerRewardMicros, Number.isSafeInteger(row.uptimeThresholdBasisPoints) ? (row.uptimeThresholdBasisPoints / 100).toFixed(2) : "", row.rewardThresholdMicros == null ? "" : microsToUsdExact(row.rewardThresholdMicros), row.firstOccurrence, row.latestOccurrence, row.observedAt, row.state];
    lines.push(cells.map(csvCell).join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}

export function validateAutomationPreferences(value = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ProviderError("AUTOMATION_PREFERENCES_INVALID", 400);
  const uptimeThresholdBasisPoints = value.uptimeThresholdBasisPoints ?? REWARD_REVIEW_DEFAULT_UPTIME_BASIS_POINTS;
  const rewardThresholdMicros = String(value.rewardThresholdMicros ?? REWARD_REVIEW_DEFAULT_REWARD_MICROS);
  if (typeof value.rewardReviewEnabled !== "boolean" || typeof value.messageTriageEnabled !== "boolean") throw new ProviderError("AUTOMATION_PREFERENCES_INVALID", 400);
  const uloReplyEnabled = value.uloReplyEnabled === undefined ? false : value.uloReplyEnabled;
  const uloReplyPaused = value.uloReplyPaused === undefined ? false : value.uloReplyPaused;
  const grokBroadcastEnabled = value.grokBroadcastEnabled === undefined ? false : value.grokBroadcastEnabled;
  const grokBroadcastPaused = value.grokBroadcastPaused === undefined ? false : value.grokBroadcastPaused;
  if (typeof uloReplyEnabled !== "boolean" || typeof uloReplyPaused !== "boolean") throw new ProviderError("AUTOMATION_PREFERENCES_INVALID", 400);
  if (typeof grokBroadcastEnabled !== "boolean" || typeof grokBroadcastPaused !== "boolean") throw new ProviderError("AUTOMATION_PREFERENCES_INVALID", 400);
  thresholdSettings({ uptimeThresholdBasisPoints, rewardThresholdMicros });
  return Object.freeze({
    rewardReviewEnabled: value.rewardReviewEnabled,
    messageTriageEnabled: value.messageTriageEnabled,
    uloReplyEnabled,
    uloReplyPaused,
    grokBroadcastEnabled,
    grokBroadcastPaused,
    uptimeThresholdBasisPoints,
    rewardThresholdMicros,
  });
}

export function parseRewardCaseUpdate(value = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ProviderError("REWARD_REVIEW_CASE_UPDATE_INVALID", 400);
  const update = {};
  if (value.state !== undefined) {
    if (!["resolved", "dismissed"].includes(value.state)) throw new ProviderError("REWARD_REVIEW_CASE_STATE_INVALID", 400);
    update.state = value.state;
  }
  if (value.supportResponse !== undefined) {
    if (typeof value.supportResponse !== "string" || value.supportResponse.length > 4000) throw new ProviderError("REWARD_REVIEW_RESPONSE_INVALID", 400);
    update.supportResponse = value.supportResponse.trim();
  }
  if (!Object.keys(update).length) throw new ProviderError("REWARD_REVIEW_CASE_UPDATE_INVALID", 400);
  return Object.freeze(update);
}

export function parseRewardDraftUpdate(value = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ProviderError("REWARD_REVIEW_DRAFT_UPDATE_INVALID", 400);
  const result = {};
  for (const [field, max] of [["recipient", 320], ["subject", 240], ["body", MAX_TEXT]]) {
    if (value[field] === undefined) continue;
    if (typeof value[field] !== "string" || value[field].length > max || (field !== "body" && !value[field].trim())) throw new ProviderError("REWARD_REVIEW_DRAFT_FIELD_INVALID", 400);
    result[field] = value[field].trim();
  }
  if (!Object.keys(result).length) throw new ProviderError("REWARD_REVIEW_DRAFT_UPDATE_INVALID", 400);
  return Object.freeze(result);
}

export function parseRewardDraftRequest(value = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || !["generate", "regenerate", "follow_up"].includes(value.action)) throw new ProviderError("REWARD_REVIEW_DRAFT_REQUEST_INVALID", 400);
  const draftId = value.draftId;
  if (draftId !== undefined && (typeof draftId !== "string" || !/^[A-Za-z0-9_-]{1,160}$/.test(draftId))) throw new ProviderError("REWARD_REVIEW_DRAFT_REQUEST_INVALID", 400);
  const caseIds = value.caseIds ?? [];
  if (!Array.isArray(caseIds) || caseIds.length > 5000 || caseIds.some(id => typeof id !== "string" || id.length < 1 || id.length > 320)) throw new ProviderError("REWARD_REVIEW_DRAFT_REQUEST_INVALID", 400);
  if ((value.action === "regenerate" && !draftId) || (value.action === "follow_up" && !caseIds.length)) throw new ProviderError("REWARD_REVIEW_DRAFT_REQUEST_INVALID", 400);
  return Object.freeze({ action: value.action, ...(draftId ? { draftId } : {}), caseIds: Object.freeze([...new Set(caseIds)]) });
}
