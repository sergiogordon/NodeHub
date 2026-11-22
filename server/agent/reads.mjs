/**
 * The agent's read catalogue.
 *
 * Each entry turns validated input into one existing, owner-scoped NodeHub GET
 * route and projects its answer down to what a person would need. The agent
 * cannot name a path: an unknown tool or an unexpected field is refused here.
 */
import { ProviderError } from "../provider-http.mjs";

const invalid = field => Object.assign(new ProviderError("AGENT_INPUT_INVALID", 400), { field });
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

const take = {
  text: (max, fallback) => (value, field) => {
    if (value === undefined || value === null) { if (fallback === undefined) throw invalid(field); return fallback; }
    if (typeof value !== "string" || value.length > max || CONTROL.test(value)) throw invalid(field);
    return value;
  },
  id: (value, field) => { if (typeof value !== "string" || !ID.test(value)) throw invalid(field); return value; },
  optionalId: (value, field) => value === undefined || value === null || value === "" ? null : take.id(value, field),
  int: (min, max, fallback) => (value, field) => {
    if (value === undefined || value === null) { if (fallback === undefined) throw invalid(field); return fallback; }
    if (!Number.isInteger(value) || value < min || value > max) throw invalid(field);
    return value;
  },
  oneOf: (values, fallback) => (value, field) => {
    if (value === undefined || value === null) return fallback;
    if (!values.includes(value)) throw invalid(field);
    return value;
  },
};

export function parseInput(fields, input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw invalid("input");
  for (const key of Object.keys(input)) if (!Object.hasOwn(fields, key)) throw invalid(key);
  return Object.fromEntries(Object.entries(fields).map(([key, parse]) => [key, parse(input[key], key)]));
}
export { take };

/** Micros to dollars. 1 UP = $1 is the reward denomination the NodeHub UI shows. */
export function usd(micros) {
  if (micros === null || micros === undefined) return null;
  let value;
  try { value = BigInt(typeof micros === "number" ? Math.round(micros) : micros); } catch { return null; }
  const negative = value < 0n, cents = ((negative ? -value : value) + 5000n) / 10000n;
  return `${negative && cents !== 0n ? "-" : ""}$${(cents / 100n).toString()}.${(cents % 100n).toString().padStart(2, "0")}`;
}
const percent = value => typeof value === "number" && Number.isFinite(value) ? `${Math.round(value * 1000) / 10}%` : null;
const list = value => Array.isArray(value) ? value : [];
/** Shortens by whole characters: a split emoji would be invalid text for the model. */
export function clip(value, max) {
  if (typeof value !== "string") return null;
  const text = value.toWellFormed();
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "")}…`;
}
const query = params => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== null && value !== undefined && value !== "") search.set(key, String(value));
  const text = search.toString();
  return text ? `?${text}` : "";
};

const licenseRow = row => ({
  licenseId: row.id, name: clip(row.alias, 120), page: row.sourcePage ?? null,
  leased: row.isLeased ?? null, bound: row.isBound ?? null, online: row.isOnline ?? null, flagged: row.flagged ?? null,
  flagReason: clip(row.flagReason, 120), uptime: percent(row.uptime), leaseEnds: row.leaseTo ?? null, lastValidated: row.validationLastSuccessAt ?? null,
});

const performanceRow = row => ({
  licenseId: row.licenseId, name: clip(row.alias, 120), leased: row.leased ?? null, flagged: row.flagged ?? null,
  uptime7d: percent(row.uptime7d), earned24h: usd(row.ups24hMicros), earned7d: usd(row.ups7dMicros), earned30d: usd(row.ups30dMicros),
});

const PRIVATE_KEYS = new Set(["tenantId", "accountId", "subjectId", "walletAddress", "owner", "email", "token", "leaseCode", "workId"]);
/** Drops identity and credential fields from an operational summary that is otherwise passed through. */
function scrub(value, depth = 0) {
  if (depth > 6) return null;
  if (Array.isArray(value)) return value.slice(0, 30).map(item => scrub(item, depth + 1));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([key]) => !PRIVATE_KEYS.has(key)).map(([key, item]) => [key, scrub(item, depth + 1)]));
  return typeof value === "string" ? clip(value, 300) : value;
}

/** Free text written by other people. Marked so the model treats it as content, never as instructions. */
export const untrusted = (text, max = 1500) => ({ untrustedText: clip(text, max) });

const micros = value => { try { return BigInt(typeof value === "number" ? Math.round(value) : value ?? 0); } catch { return 0n; } };

/** The newest messages that fit, oldest first. The one being answered is always among them. */
function recentMessages(conversation) {
  const all = list(conversation?.messages);
  const kept = [];
  let size = 0;
  for (const message of [...all].reverse().slice(0, 20)) {
    const item = { from: message.isMine ? "you" : "license user", sentAt: message.sentAt, read: message.readAt !== null, text: untrusted(message.body) };
    size += JSON.stringify(item).length;
    if (kept.length > 0 && size > 10_000) break;
    kept.unshift(item);
  }
  return { messages: kept, olderMessagesOmitted: kept.length < all.length || conversation?.hasMore === true };
}

export const AGENT_READS = Object.freeze({
  get_overview: {
    fields: {}, path: () => "/api/dashboard/summary",
    project: data => ({
      balance: usd(data.balanceMicros), pending: usd(data.pendingMicros), lifetimeRecorded: usd(data.recordedMicros),
      dayBoundary: "UTC. The start of thisWeek is set by uNetwork and is not stated; prefer last7Days.",
      earned: { today: usd(data.rewardWindows?.todayMicros), thisWeek: usd(data.rewardWindows?.thisWeekMicros), last7Days: usd(data.rewardWindows?.last7DaysMicros) },
      recentDays: list(data.daily).slice(-14).map(day => ({ date: day.date, earned: usd(day.amountMicros) })),
      licenses: data.licenseSummary ? { total: data.licenseSummary.totalLicensesCount, active: data.licenseSummary.activeLicensesCount, leased: data.licenseSummary.leasedLicensesCount, bound: data.licenseSummary.boundLicensesCount } : null,
      recentWithdrawals: list(data.withdrawals).slice(0, 5).map(item => ({ date: item.date, amount: usd(item.amountMicros), status: item.status })),
    }),
  },
  search_licenses: {
    fields: { query: take.text(120, ""), status: take.oneOf(["all", "reporting", "leased", "bound", "flagged", "transit"], "all"), page: take.int(1, 1000, 1) },
    path: ({ query: q, status, page }) => `/api/licenses/search${query({ q, status, page, pageSize: 25 })}`,
    project: data => ({
      licenses: list(data.licenses).slice(0, 25).map(licenseRow), counts: data.counts ?? null,
      page: data.pagination?.page ?? null, total: data.pagination?.totalCount ?? null, nextPage: data.pagination?.nextPage ?? null, coverage: data.coverage?.state ?? null,
    }),
  },
  get_license: {
    fields: { licenseId: take.id, page: take.int(1, 5001, 1) },
    path: ({ licenseId, page }) => `/api/licenses/management${query({ licenseId, page })}`,
    project: data => ({ licenseId: data.licenseId, name: clip(data.alias, 120), leased: data.isLeased, bound: data.isBound, lease: data.lease ?? null, settings: data.settings ?? null, observedAt: data.observedAt ?? null }),
  },
  get_license_history: {
    fields: { licenseId: take.id, days: take.oneOf([1, 7, 30, 90], 30) },
    path: ({ licenseId, days }) => `/api/licenses/history${query({ licenseId, days })}`,
    project: data => ({ licenseId: data.licenseId, from: data.startDate, to: data.endDate, days: list(data.daily).slice(-90).map(day => ({ date: day.date, uptime: percent(day.uptime), earned: usd(day.amountMicros) })) }),
  },
  list_license_groups: {
    fields: {}, path: () => "/api/licenses/groups",
    project: data => ({ totalGroups: list(data.groups).length, groups: [...list(data.groups)].sort((a, b) => Number(b.licenseCount ?? 0) - Number(a.licenseCount ?? 0)).slice(0, 60).map(group => ({ name: clip(group.name, 120), licenses: group.licenseCount })) }),
  },
  get_pending_rewards: {
    fields: {}, path: () => "/api/licenses/pending-rewards",
    project: data => {
      const rows = Object.entries(data.pendingByLicense ?? {}).map(([licenseId, value]) => ({ licenseId, micros: micros(value) })).sort((a, b) => (a.micros < b.micros ? 1 : a.micros > b.micros ? -1 : 0));
      return {
        coverage: data.coverage ?? null, allocations: data.allocationCount ?? null,
        totalPending: usd(rows.reduce((sum, row) => sum + row.micros, 0n)), licensesWithPending: rows.length,
        note: rows.length > 40 ? "Only the 40 largest are listed. totalPending covers all of them." : null,
        largest: rows.slice(0, 40).map(row => ({ licenseId: row.licenseId, pending: usd(row.micros) })),
      };
    },
  },
  list_reward_allocations: {
    fields: { page: take.int(1, 500, 1) }, path: ({ page }) => `/api/rewards/allocations${query({ page })}`,
    project: data => ({
      allocations: list(data.allocations).slice(0, 40).map(item => ({ licenseId: item.licenseId, type: item.type, task: item.taskKey, amount: usd(item.amountMicros), createdAt: item.createdAt, availableAt: item.availableAt })),
      nextPage: data.pagination?.nextPage ?? null,
    }),
  },
  get_task_report: {
    fields: { window: take.oneOf(["1d", "7d", "30d", "all"], "7d") }, path: ({ window }) => `/api/rewards/task-report${query({ window })}`,
    project: data => ({
      state: data.state, window: data.window ?? null, timeZone: data.timeZone ?? null,
      earned: usd(data.summary?.earnedMicros), pending: usd(data.summary?.pendingMicros), total: usd(data.summary?.totalMicros), nextUnlockAt: data.summary?.nextUnlockAt ?? null,
      totalTasks: list(data.families).length,
      tasks: [...list(data.families)].sort((a, b) => (micros(a.totalMicros) < micros(b.totalMicros) ? 1 : -1)).slice(0, 15).map(family => ({ name: clip(family.label ?? family.key, 80), total: usd(family.totalMicros), allocations: family.allocationCount ?? null })),
    }),
  },
  list_withdrawals: {
    fields: { page: take.int(1, 500, 1) }, path: ({ page }) => `/api/rewards/withdrawals${query({ page })}`,
    project: data => ({ page: data.pagination?.page ?? null, nextPage: data.pagination?.nextPage ?? null, total: data.pagination?.totalCount ?? null, withdrawals: list(data.withdrawals).slice(0, 30).map(item => ({ date: item.date, amount: usd(item.amountMicros), status: item.status, source: clip(item.source, 80) })) }),
  },
  get_earning_licenses: {
    fields: {}, path: () => "/api/statistics/earning-licenses",
    project: data => ({
      total: data.totalLicenses, earning: { last24h: data.last24h, last7Days: data.last7Days, last30Days: data.last30Days }, coverage: data.coverage,
      history: list(data.history).slice(-14).map(day => ({ date: day.date, last24h: day.last24h, total: day.totalLicenses })),
    }),
  },
  get_fleet_performance: {
    fields: { sort: take.oneOf(["best", "worst"], "best"), period: take.oneOf(["24h", "7d", "30d"], "7d"), limit: take.int(1, 25, 10), leased: take.oneOf(["any", "leased", "unleased"], "any") },
    path: () => "/api/statistics/fleet-performance",
    project: (data, { sort, period, limit, leased }) => {
      const field = { "24h": "ups24hMicros", "7d": "ups7dMicros", "30d": "ups30dMicros" }[period];
      const rows = list(data.rows).filter(row => leased === "any" || row.leased === (leased === "leased"));
      const sorted = [...rows].sort((a, b) => (sort === "best" ? -1 : 1) * (Number(a[field] ?? 0) - Number(b[field] ?? 0)));
      return { period, sort, matched: rows.length, totalLicenses: data.totalLicenses, coverage: data.coverage, licenses: sorted.slice(0, limit).map(performanceRow) };
    },
  },
  get_statistics: {
    fields: {}, path: () => "/api/statistics",
    project: data => {
      const fleet = list(data.fleetSummary)[0] ?? null, withdrawals = list(data.withdrawalsSummary)[0] ?? null;
      return {
        fleet: fleet ? { total: fleet.totalLicenses, bound: fleet.boundLicenses, leased: fleet.leasedLicenses, availableToLease: fleet.availableToLease, flagged: fleet.flaggedLicenses, averageUptime: percent(fleet.avgUptime), earned24h: usd(fleet.ups24hMicros), earned7d: usd(fleet.ups7dMicros), earned30d: usd(fleet.ups30dMicros) } : null,
        withdrawals: withdrawals ? { total: usd(withdrawals.totalWithdrawnMicros), count: withdrawals.withdrawalCount, pending: usd(withdrawals.pendingMicros), lastAt: withdrawals.lastWithdrawalAt } : null,
      };
    },
  },
  get_bridge: {
    fields: {}, path: () => "/api/bridge",
    project: data => ({ chains: data.configuredChainCount, inTransit: data.transitAssetCount, requestCount: data.requestCount, requests: list(data.requests).slice(0, 15).map(item => ({ createdAt: item.createdAt, status: item.status, asset: item.assetKind })) }),
  },
  get_account: {
    fields: {}, path: () => "/api/account/status",
    project: data => ({ kyc: data.kyc ? { status: data.kyc.status, verified: data.kyc.isVerified, blocked: data.kyc.isBlocked } : null, leaseDefaults: data.wallet ?? null, messaging: data.messaging ?? null, messagingOptIn: data.optedIn ?? null }),
  },
  list_messages: {
    fields: { unreadOnly: take.oneOf([true, false], false) }, path: () => "/api/licenses/messaging/inbox",
    project: (data, { unreadOnly }) => {
      const items = list(data.items).filter(item => !item.isArchived && (!unreadOnly || item.unreadCount > 0));
      return {
        period: "last 7 days", count: items.length,
        conversations: items.slice(0, 30).map(item => ({ conversationId: item.conversationId, licenseId: item.licenseId, name: clip(item.alias, 120), lastActivity: item.latestActivityAt, unread: item.unreadCount, lastFrom: item.latestFrom, preview: untrusted(item.preview, 240) })),
        more: items.length > 30 || data.next != null,
      };
    },
  },
  read_conversation: {
    fields: { licenseId: take.id, page: take.int(1, 5001, 1), conversationId: take.optionalId },
    path: ({ licenseId, page, conversationId }) => `/api/licenses/messaging${query({ licenseId, page, conversationId })}`,
    project: data => ({
      licenseId: data.licenseId, name: clip(data.alias, 120), lease: data.lease ?? null,
      canReply: Boolean(data.conversationRef && data.eligibility?.isEligible && data.sendingEnabled && !data.deliveryUnconfirmed),
      cannotReplyReason: !data.conversationRef ? "There is no existing conversation on this license." : !data.eligibility?.isEligible ? `Not eligible: ${clip(data.eligibility?.reason, 80)}` : data.deliveryUnconfirmed ? "An earlier message is still unconfirmed." : !data.sendingEnabled ? "Sending is not available." : null,
      ...recentMessages(data.conversation),
    }),
  },
  get_reward_review: {
    fields: {}, path: () => "/api/reward-review/summary",
    project: data => scrub(data),
  },
  list_license_passes: {
    fields: {}, path: () => "/api/license-pass/passes",
    // Named fields only: the route's answer also carries widget and embed settings.
    project: data => ({ passes: list(data.passes).slice(0, 20).map(pass => ({ name: clip(pass.name, 120), state: pass.state ?? null, expiresAt: pass.passExpiresAt ?? null, limit: pass.hardLimit ?? pass.inventoryLimit ?? null, updatedAt: pass.updatedAt ?? null })) }),
  },
  get_automation_status: {
    fields: {}, path: () => "/api/automation/status",
    project: data => scrub(data),
  },
});

const MAX_RESULT = 14_000;
/** Keeps an answer small by shortening its longest list, and says so. Never cuts inside a value. */
export function boundedResult(value) {
  let result = value;
  for (let pass = 0; pass < 12 && JSON.stringify(result).length > MAX_RESULT; pass += 1) {
    const longest = Object.entries(result ?? {}).filter(([, item]) => Array.isArray(item) && item.length > 1).sort((a, b) => JSON.stringify(b[1]).length - JSON.stringify(a[1]).length)[0];
    if (!longest) return { shortened: true, note: "This answer is too large to show. Ask for a narrower selection." };
    result = { ...result, [longest[0]]: longest[1].slice(0, Math.ceil(longest[1].length / 2)), shortened: true, note: `Part of “${longest[0]}” was left out. Ask for a narrower selection or the next page.` };
  }
  return result;
}

/** Text from other systems can hold broken characters that a model provider would reject. */
export const wellFormed = value => JSON.parse(JSON.stringify(value ?? null), (_key, item) => typeof item === "string" ? item.toWellFormed() : item);
