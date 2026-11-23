import { authenticatedReadsFixture } from "./fixtures.mjs";

const DAY_MS = 86_400_000;
const LICENSE_COUNT = 1000;
const LEASED_COUNT = 781;
const BOUND_COUNT = 781;
// Keep a complete comparison history for every period the Insights surface
// offers. Only the most recent month is expanded into allocation rows so the
// demo remains fast to load while its aggregate daily read can answer 7D, 30D,
// and 90D comparisons without falling back to an unavailable value.
const HISTORY_DAYS = 180;
const ALLOCATION_HISTORY_DAYS = 30;
const LICENSES_PER_NODE = 200;

const NODE_NAMES = ["Northstar", "Harbor", "Summit", "Cedar", "Orbit"];

function groupDefinitions() {
  return NODE_NAMES.map((name, nodeIndex) => ({
    id: `demo-group-node-${String(nodeIndex + 1).padStart(2, "0")}`,
    name: `${name} node · ${LICENSES_PER_NODE} licenses`,
    indexes: Array.from({ length: LICENSES_PER_NODE }, (_, offset) => nodeIndex * LICENSES_PER_NODE + offset),
  }));
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function isoDay(day) {
  return new Date(day).toISOString().slice(0, 10);
}

function isoAt(day, hour) {
  return new Date(day + hour * 3_600_000).toISOString();
}

function addDays(day, offset) {
  return day + offset * DAY_MS;
}

function licenseId(index) {
  return index === 0 ? "fixture-license-1" : `demo-license-${String(index + 1).padStart(2, "0")}`;
}

function nodeId(index) {
  const nodeIndex = Math.floor(index / LICENSES_PER_NODE);
  return nodeIndex === 0 ? "fixture-node-1" : `demo-node-${String(nodeIndex + 1).padStart(2, "0")}`;
}

function leaseUserId(index) {
  return index === 0 ? "fixture-ulo-user-1" : `demo-ulo-${String(index + 1).padStart(2, "0")}`;
}

function licenseAlias(index) {
  const alias = `${NODE_NAMES[Math.floor(index / LICENSES_PER_NODE)]} · License ${String(index + 1).padStart(3, "0")}`;
  return index === 0 ? `Synthetic license · ${alias}` : alias;
}

function makeLicense(index, nowDay) {
  const id = licenseId(index);
  const leased = index < LEASED_COUNT;
  // Two flagged records swap assignment so the demo can show an open lease
  // awaiting a device while keeping the fleet totals and pass-ready stock stable.
  const bound = index === 781 || (index < BOUND_COUNT && index !== 137);
  const flagged = index % 137 === 0 || index === 781;
  const inTransit = index >= 900 && index < 906;
  const online = !flagged && !inTransit && index % 53 !== 0;
  const uptime = index % 137 === 0 ? 0.812 : index % 89 === 0 ? 0.884 : 0.82 + ((index * 37) % 170) / 1000;
  return {
    id,
    alias: licenseAlias(index),
    isBound: bound,
    attested: index !== 15,
    isLeased: leased,
    flagged,
    ownerId: "demo-owner",
    nodeId: nodeId(index),
    leaseUserId: leased ? leaseUserId(index) : null,
    leaseTo: leased ? new Date(nowDay + 120 * DAY_MS + index * DAY_MS).toISOString() : null,
    isOnline: online,
    inTransit,
    uptime,
    createdAt: new Date(nowDay - (90 + index) * DAY_MS).toISOString(),
    updatedAt: new Date(nowDay - (index % 4) * DAY_MS).toISOString(),
    validationLastSuccessAt: online ? isoAt(nowDay - (index % 3), 9) : null,
    attestationTier: index < BOUND_COUNT ? "standard" : "pending",
    flagReason: flagged ? (index === 7 ? "Uptime below operator threshold" : "Provider review required") : null,
    totalCount: LICENSE_COUNT,
  };
}

function makeAllocation(index, day, licenseIndex, amountMicros, hour, pending = false) {
  const id = `demo-allocation-${String(index).padStart(3, "0")}`;
  return {
    id,
    userId: "fixture-uno-user-1",
    type: "node_reward",
    description: pending ? "Synthetic reward awaiting availability" : "Synthetic node reward",
    nodeId: nodeId(licenseIndex),
    licenseId: licenseId(licenseIndex),
    licenseLeaseId: licenseIndex < LEASED_COUNT ? `demo-lease-${String(licenseIndex + 1).padStart(2, "0")}` : null,
    taskKey: licenseIndex % 3 === 0 ? "synthetic-bandwidth" : licenseIndex % 3 === 1 ? "synthetic-compute" : "synthetic-routing",
    taskMetadata: { fixture: true, cohort: licenseIndex < 6 ? "core" : licenseIndex < 11 ? "growth" : "review" },
    completedAt: pending ? null : isoAt(day, hour),
    createdAt: isoAt(day, Math.max(0, hour - 1)),
    amountMicros,
    availableAt: pending ? new Date(day + DAY_MS * 2).toISOString() : null,
  };
}

function makeHistory(nowDay) {
  const allocations = [];
  const daily = [];
  let allocationIndex = 1;
  let total = 0;
  let last7 = 0;
  let thisWeek = 0;
  let today = 0;
  let pending = 0;
  const perLicense24h = Array.from({ length: LEASED_COUNT }, () => 0);
  const perLicense7d = Array.from({ length: LEASED_COUNT }, () => 0);
  const perLicense30d = Array.from({ length: LEASED_COUNT }, () => 0);
  const todayDate = isoDay(nowDay);
  const currentWeekStart = nowDay - new Date(nowDay).getUTCDay() * DAY_MS;

  for (let offset = -(HISTORY_DAYS - 1); offset <= 0; offset += 1) {
    const day = addDays(nowDay, offset);
    const dayDate = isoDay(day);
    const rowsForDay = [];
    const includeAllocations = offset >= -(ALLOCATION_HISTORY_DAYS - 1);
    let amountForDay = 0;
    for (let licenseIndex = 0; licenseIndex < LEASED_COUNT; licenseIndex += 1) {
      const uptimeFactor = 0.82 + ((licenseIndex * 37) % 170) / 1000;
      const dayFactor = 0.94 + ((offset + HISTORY_DAYS) % 7) * 0.02;
      // The nominal earning rate is 0.66 UP before uptime variation, which
      // produces an account-level average close to $0.60 per leased license per
      // day across the intentionally varied uptime distribution.
      const amount = Math.round(660_000 * Math.min(1.2, Math.max(0.45, uptimeFactor * dayFactor)));
      amountForDay += amount;
      if (includeAllocations) {
        const row = makeAllocation(allocationIndex, day, licenseIndex, amount, 7 + (licenseIndex % 11));
        allocationIndex += 1;
        rowsForDay.push(row);
        allocations.push(row);
        perLicense30d[licenseIndex] += amount;
      }
      if (offset >= -6) perLicense7d[licenseIndex] += amount;
      if (offset === 0) perLicense24h[licenseIndex] += amount;
    }
    if (offset === 0) {
      for (let pendingIndex = 0; pendingIndex < 20; pendingIndex += 1) {
        const pendingRow = makeAllocation(allocationIndex, day, (pendingIndex * 17) % LEASED_COUNT, 225_000 + pendingIndex * 4_000, 18, true);
        allocationIndex += 1;
        allocations.push(pendingRow);
        pending += pendingRow.amountMicros;
      }
    }

    const amountMicros = amountForDay;
    const allocationCount = includeAllocations ? rowsForDay.length : 0;
    daily.push({ date: dayDate, bucket: "all", sumMicros: amountMicros, allocationCount });
    if (includeAllocations) total += amountMicros;
    if (offset >= -6) last7 += amountMicros;
    if (day >= currentWeekStart) thisWeek += amountMicros;
    if (dayDate === todayDate) today += amountMicros;
  }

  return { allocations, daily, total, last7, thisWeek, today, pending, perLicense24h, perLicense7d, perLicense30d };
}

function makeDemoMessaging(fixture, licenses, nowDay) {
  const leased = licenses.filter(row => row.isLeased);
  const summary = leased.map((license, index) => ({
    id: `demo-conversation-${String(index + 1).padStart(2, "0")}`,
    licenseId: license.id,
    licenseAlias: license.alias,
    leaseId: `demo-lease-${String(index + 1).padStart(2, "0")}`,
    leaseStartAt: new Date(nowDay - (20 + index) * DAY_MS).toISOString(),
    leaseEndAt: license.leaseTo,
    lastMessageAt: isoAt(addDays(nowDay, -(index % 6)), 11),
    lastMessageSenderUserId: index % 3 === 0 ? "demo-ulo" : "fixture-uno-user-1",
    lastMessageBody: "REDACTED",
    unreadCount: index % 4 === 0 ? 2 : index % 3 === 0 ? 1 : 0,
    isArchived: false,
  }));
  fixture.messaging = summary;
  fixture.messagingDetail.eligibility = leased.map((license, index) => ({
    isEligible: true,
    reason: "OK",
    activeLeaseId: `demo-lease-${String(index + 1).padStart(2, "0")}`,
    conversationId: `demo-conversation-${String(index + 1).padStart(2, "0")}`,
    unoUserId: "fixture-uno-user-1",
    uloUserId: leaseUserId(index),
    unoOptedIn: true,
    uloOptedIn: true,
  }));
  const first = leased[0];
  fixture.messagingDetail.conversationForLease = {
    id: "demo-conversation-01",
    leaseId: "demo-lease-01",
    unoUserId: "fixture-uno-user-1",
    uloUserId: leaseUserId(0),
    createdAt: new Date(nowDay - 20 * DAY_MS).toISOString(),
    updatedAt: isoAt(nowDay, 11),
    unoBlockedAt: null,
    uloBlockedAt: null,
    unoLastReadAt: new Date(nowDay - DAY_MS).toISOString(),
    uloLastReadAt: null,
  };
  fixture.messagingDetail.conversation = {
    conversation: {
      id: "demo-conversation-01",
      leaseId: "demo-lease-01",
      unoUserId: "fixture-uno-user-1",
      uloUserId: leaseUserId(0),
      licenseId: first.id,
      createdAt: new Date(nowDay - 20 * DAY_MS).toISOString(),
      updatedAt: isoAt(nowDay, 11),
      unoBlockedAt: null,
      uloBlockedAt: null,
      unoLastReadAt: new Date(nowDay - DAY_MS).toISOString(),
      uloLastReadAt: null,
    },
    messages: [
      { id: "demo-message-01", body: "REDACTED", sentAt: isoAt(nowDay - DAY_MS, 11), senderUserId: leaseUserId(0), readAt: null },
      { id: "demo-message-02", body: "REDACTED", sentAt: isoAt(nowDay - DAY_MS, 13), senderUserId: "fixture-uno-user-1", readAt: null },
    ],
    hasMore: false,
    userRole: "uno",
    isArchived: false,
    myOptIn: true,
    theirOptIn: true,
  };
}

export function createDemoFixture(now = Date.now()) {
  const fixture = clone(authenticatedReadsFixture);
  const nowDay = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
  const licenses = Array.from({ length: LICENSE_COUNT }, (_, index) => makeLicense(index, nowDay));
  const history = makeHistory(nowDay);
  const groups = groupDefinitions().map(group => ({
    id: group.id,
    name: group.name,
    licenseCount: group.indexes.length,
    licenseIds: group.indexes.map(licenseId),
    licenses: group.indexes.map(index => ({ id: licenseId(index), alias: licenseAlias(index) })),
    createdAt: new Date(nowDay - 60 * DAY_MS).toISOString(),
    updatedAt: new Date(nowDay - 2 * DAY_MS).toISOString(),
  }));
  const performance = licenses.map((license, index) => ({
    licenseId: license.id,
    alias: license.alias,
    nodeId: license.nodeId,
    groups: groupDefinitions().filter(group => group.indexes.includes(index)).map(group => ({ id: group.id, name: group.name })),
    leased: license.isLeased,
    bound: license.isBound,
    flagged: license.flagged,
    uptime7d: license.uptime,
    ups24hMicros: history.perLicense24h[index] ?? 0,
    ups7dMicros: history.perLicense7d[index] ?? 0,
    ups30dMicros: history.perLicense30d[index] ?? 0,
    upsAllMicros: history.perLicense30d[index] ?? 0,
    totalCount: LICENSE_COUNT,
  }));
  const active = licenses.filter(row => row.isLeased).length;
  const bound = licenses.filter(row => row.isBound).length;
  const flagged = licenses.filter(row => row.flagged).length;
  const availableToLease = licenses.filter(row => !row.isLeased && !row.inTransit).length;
  fixture.licenses = {
    ...fixture.licenses,
    groups,
    list: licenses,
    ids: licenses.map(({ id, alias, isBound, isLeased, attested, attestationTier }) => ({ id, alias, isBound, isLeased, attested, attestationTier })),
    summary: [{ totalLicensesCount: LICENSE_COUNT, activeLicensesCount: BOUND_COUNT, leasedLicensesCount: active, boundLicensesCount: bound, recentlyValidLicensesCount: BOUND_COUNT - flagged }],
    analyticsByLicense: Array.from({ length: HISTORY_DAYS }, (_, index) => ({ date: isoDay(addDays(nowDay, -(HISTORY_DAYS - 1 - index))), uptime: 0.934 + (index % 8) / 1000 })),
    settings: [{ licenseId: licenses[0].id, leaseDefaultSharePercentage: 45, leaseDefaultDurationMonths: 12, leaseDefaultMinUptimePercentage: 60, marketplaceOn: true }],
    leaseDetails: { endAt: licenses[0].leaseTo, startAt: new Date(nowDay - 20 * DAY_MS).toISOString(), leaseCode: "demo-lease-01", sharePercentage: 45, minUptimePercentage: 60 },
    activeLeasesByUlo: active,
  };
  fixture.rewards = {
    ...fixture.rewards,
    balance: 8_452_000,
    allocations: history.allocations,
    allocationsSummary: [{ totalAmountMicros: history.total, last7DaysAmountMicros: history.last7, thisWeekAmountMicros: history.thisWeek, todayAmountMicros: history.today, pendingAmountMicros: history.pending }],
    withdrawals: [
      { id: "demo-withdrawal-01", externalId: "demo-external-01", userId: "fixture-uno-user-1", amountMicros: 2_250_000, bypassedMinimum: false, createdAt: new Date(nowDay - 5 * DAY_MS).toISOString(), completedAt: new Date(nowDay - 4 * DAY_MS).toISOString(), failedAt: null, request: { fixture: true }, quote: { fixture: true }, settlement: { fixture: true } },
      { id: "demo-withdrawal-02", externalId: "demo-external-02", userId: "fixture-uno-user-1", amountMicros: 1_850_000, bypassedMinimum: false, createdAt: new Date(nowDay - 18 * DAY_MS).toISOString(), completedAt: new Date(nowDay - 17 * DAY_MS).toISOString(), failedAt: null, request: { fixture: true }, quote: { fixture: true }, settlement: { fixture: true } },
    ],
    dailyStatistics: history.daily,
  };
  fixture.statistics = {
    ...fixture.statistics,
    incentivesByHour: [7, 9, 11, 13, 16].map(hour => ({ hourUtc: hour, sumMicros: Math.round(history.total / 5), allocationCount: Math.max(1, Math.round(history.allocations.length / 5)) })),
    withdrawalsSummary: [{ totalWithdrawnMicros: 4_100_000, withdrawalCount: 2, avgWithdrawalMicros: 2_050_000, pendingMicros: 0, pendingCount: 0, lastWithdrawalAt: new Date(nowDay - 4 * DAY_MS).toISOString(), lastWithdrawalMicros: 2_250_000 }],
    fleetSummary: [{ availableToLease, avgUptime: licenses.reduce((sum, row) => sum + row.uptime, 0) / licenses.length, bestUptime: Math.max(...licenses.map(row => row.uptime)), boundLicenses: bound, flaggedLicenses: flagged, leased24h: 1, leasedLicenses: active, leasedNotBonded: licenses.filter(row => row.isLeased && !row.isBound).length, totalLicenses: LICENSE_COUNT, ups7dMicros: history.last7, ups24hMicros: history.today, ups30dMicros: history.total, worstUptime: Math.min(...licenses.map(row => row.uptime)) }],
    licenseDaily: history.daily.map((row, index) => ({ date: row.date, uptime: 0.934 + (index % 8) / 1000, sumMicros: row.sumMicros, allocationCount: row.allocationCount, buckets: ["Synthetic"] })),
    licenseEvents: [],
    licensePerformance: performance,
  };
  fixture.bridge = {
    ...fixture.bridge,
    transitAssets: [{ kind: "node", id: "demo-node-15", licenseCount: 1 }],
    requests: [{ requestId: "demo-bridge-request-01", createdAt: isoAt(nowDay - 2 * DAY_MS, 10), status: "requested", assetKind: "node", licenseCount: 1, srcChainId: 1, dstChainId: 999, srcTxHash: "REDACTED", amountOwedWei: "50000000" }],
  };
  makeDemoMessaging(fixture, licenses, nowDay);
  const scale = demoAllocationScale();
  if (scale) fixture.rewards.allocations = scaledTaskAllocations(scale, nowDay);
  return fixture;
}

function demoAllocationScale() {
  const raw = process.env.BFF_DEMO_ALLOCATION_COUNT;
  if (typeof raw !== "string" || !/^[1-9]\d{0,5}$/.test(raw)) return 0;
  const count = Number(raw);
  return count >= 100 && count <= 200000 ? count : 0;
}

/** A dense allocation history for the Tasks speed check. The rest of the demo stays on the small fixture. */
function scaledTaskAllocations(count, nowDay) {
  const cli = Math.round(count * 0.163);
  const telemetry = count - cli;
  const other = Math.max(1, Math.round(count * 0.004));
  const rows = [];
  for (let index = 0; index < count; index += 1) {
    const day = nowDay - (index % 120) * 86_400_000;
    const pending = index < 24;
    const taskKey = index < telemetry ? null : index < telemetry + other ? "snr_roaming" : "cli_task";
    rows.push({
      id: `demo-allocation-${String(index + 1).padStart(6, "0")}`,
      userId: "fixture-uno-user-1",
      type: "node_reward",
      description: pending ? "Synthetic reward awaiting availability" : "Synthetic node reward",
      nodeId: "fixture-node-1",
      licenseId: `demo-license-${String((index % 781) + 1).padStart(4, "0")}`,
      licenseLeaseId: null,
      taskKey,
      taskMetadata: null,
      completedAt: pending ? null : new Date(day + 12 * 3_600_000).toISOString(),
      createdAt: new Date(day + 11 * 3_600_000).toISOString(),
      amountMicros: 500_000 + (index % 17) * 1_000,
      availableAt: pending ? new Date(nowDay + 2 * 86_400_000).toISOString() : null,
    });
  }
  return rows;
}

export const demoAuthenticatedReadsFixture = createDemoFixture();
