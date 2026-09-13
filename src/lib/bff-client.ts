import type { EarningLicenseSnapshot } from "./earning-license-series";

export type ReadState = "ok" | "unavailable" | "partial" | "error";
export type SourceState = "unverified" | "unavailable" | "ok" | "error";
const MAX_READ_TIMEOUT_MS = 120000;

export type SourceStatus = {
  id: string;
  state: SourceState;
};

const READ_STATES = new Set<ReadState>(["ok", "partial", "unavailable", "error"]);
const SOURCE_STATES = new Set<SourceState>(["unverified", "unavailable", "ok", "error"]);

export type ReadEnvelope<T> = {
  version: 1;
  route: string;
  state: ReadState;
  reason?: string;
  data: T | null;
  sources: SourceStatus[];
  requestId?: string;
};

export type PageInfo = {
  page: number;
  pageSize: number;
  returnedCount: number | null;
  totalCount: number | null;
  nextPage: number | null;
  unavailable: boolean;
};

export type RewardAllocation = {
  id: string; type: string; createdAt: string; amountMicros: string | null;
  description?: string | null; taskKey?: string | null;
  completedAt?: string | null; availableAt?: string | null;
};

export type RewardsHistory = {
  source: "upstream" | "synthetic-fixture";
  pagination?: PageInfo;
  withdrawals?: DashboardWithdrawal[];
  allocations?: RewardAllocation[];
};

export type LicensePendingRewards = {
  source: "upstream" | "synthetic-fixture";
  coverage: "complete";
  allocationCount: number;
  pendingByLicense: Record<string, string>;
  fetchedAt?: string;
};

export type LicenseHistoryData = {
  source: "upstream";
  licenseId: string;
  startDate: string;
  endDate: string;
  days: number;
  daily: Array<{ date: string; uptime: number; amountMicros: string; allocationCount: number; buckets: string[] }>;
  fetchedAt: string;
};

export type LicenseManagementData = {
  source: "upstream" | "synthetic-fixture";
  licenseId: string;
  alias: string | null;
  isBound: boolean | null;
  isLeased: boolean | null;
  lease: { startAt: string | null; endAt: string | null; sharePercentage: number; minUptimePercentage: number } | null;
  settings: { leaseDefaultSharePercentage: number; leaseDefaultDurationMonths: number; leaseDefaultMinUptimePercentage: number; marketplaceOn: boolean } | null;
  observedAt: string;
};

export type EarningLicenseCounts = {
  source: "upstream"; totalLicenses: number; last24h: number; last7Days: number; last30Days: number;
  coverage: "complete"; basis: "positive-net-rewards"; startedAt: string; fetchedAt: string;
  history?: EarningLicenseSnapshot[];
};

export type FleetPerformanceScan = {
  source: "upstream";
  totalLicenses: number;
  coverage: "complete";
  startedAt: string;
  fetchedAt: string;
  rows: Array<StatisticsOverview["licensePerformance"][number]>;
};

export function getEarningLicenseCounts(fetcher?: typeof fetch, signal?: AbortSignal) {
  return readEnvelope<EarningLicenseCounts>("/api/statistics/earning-licenses", fetcher, signal, 110000);
}

export function getFleetPerformanceScan(fetcher?: typeof fetch, signal?: AbortSignal) {
  return readEnvelope<FleetPerformanceScan>("/api/statistics/fleet-performance", fetcher, signal, 110000);
}

export function getLicenseHistory(licenseId: string, days = 30, fetcher?: typeof fetch, signal?: AbortSignal) {
  return readEnvelope<LicenseHistoryData>(`/api/licenses/history?licenseId=${encodeURIComponent(licenseId)}&days=${days}`, fetcher, signal);
}

export function getLicenseManagement(licenseId: string, page: number, fetcher?: typeof fetch, signal?: AbortSignal) {
  return readEnvelope<LicenseManagementData>(`/api/licenses/management?licenseId=${encodeURIComponent(licenseId)}&page=${page}`, fetcher, signal);
}

export type BridgeChain = {
  bridgeAddress: string;
  chainId: number;
  claimRequired: boolean;
  licenseAddress: string;
  name: string;
  nodeAddress: string;
};

export type BridgeConfig = { chains: BridgeChain[] };
export type KycCountry = { code: string; name: string };
export type KycCountries = { countries: KycCountry[] };

export type BridgeQuote = {
  dstChainId: number;
  gasUnits: string | number;
  gasPriceWei: string | number;
  estimatedCostWei: string | number;
  estimatedOwedWei: string | number;
  marginBps: string | number;
  sampledAt: string;
};

export type BridgeRequest = {
  requestId: string;
  createdAt: string;
  status: string;
  assetKind: string;
  licenseCount: number;
  srcChainId: number;
  dstChainId: number;
  amountOwedWei?: string;
};

export type LicensesOverview = {
  pagination?: PageInfo;
  source: "synthetic-fixture" | "upstream";
  summary: {
    totalLicensesCount: number;
    activeLicensesCount: number;
    leasedLicensesCount: number;
    boundLicensesCount: number;
    recentlyValidLicensesCount: number;
  } | null;
  groups: Array<{ id?: string; name?: string; licenseCount: number }>;
  licenses?: Array<{
    id: string; alias?: string | null; isBound?: boolean | null; isLeased?: boolean | null; flagged?: boolean | null; attested?: boolean | null;
    nodeId?: string | null; deviceName?: string | null; isOnline?: boolean | null; uptime?: number | null; chainId?: number | null; inTransit?: boolean | null;
    activationStartAt?: string | null; activationEndAt?: string | null; leaseFrom?: string | null; leaseTo?: string | null; validationLastSuccessAt?: string | null; attestationTier?: string | null; flagReason?: string | null;
    distribution?: { unoPercentage: number; uloPercentage: number; source: "active-lease" | "license-default" } | null;
  }>;
  activationCredits?: number | null;
};

export type BridgeOverview = {
  source: "synthetic-fixture" | "upstream";
  configuredChainCount: number | null;
  transitAssetCount: number | null;
  requestCount?: number | null;
  quote: BridgeQuote | null;
  chains?: BridgeChain[];
  requests: BridgeRequest[];
};

export type KycStatus = {
  status?: string;
  gateStatus?: string;
  reviewState?: string;
  verificationType?: string;
  createdAt?: string;
  updatedAt?: string;
  verifiedAt?: string;
  isVerified?: boolean;
  isBlocked?: boolean;
  gateEnabled?: boolean;
  gateBlocked?: boolean;
  failedAttempts?: number;
};

export type WalletSettings = {
  licenseLeaseDefaultSharePercentage?: number;
  licenseLeaseDefaultDurationMonths?: number;
  licenseLeaseDefaultMinUptimePercentage?: number;
  licenseMarketplaceOn?: boolean;
} | null;

export type MessagingSummary = {
  conversationCount: number;
  unreadCount: number;
  lastMessageAt: string | null;
};

export type AccountStatus = {
  source: "synthetic-fixture" | "upstream";
  kyc: KycStatus | null;
  wallet: WalletSettings;
  messaging: MessagingSummary | null;
  optedIn: boolean | null;
};

export type StatisticsOverview = {
  pagination?: PageInfo;
  source: "synthetic-fixture" | "upstream";
  incentivesByHour: Array<{ hourUtc: number; sumMicros: number; allocationCount: number }>;
  withdrawalsSummary: Array<{
    totalWithdrawnMicros: number;
    withdrawalCount: number;
    avgWithdrawalMicros: number;
    pendingMicros: number;
    pendingCount: number;
    lastWithdrawalAt: string | null;
    lastWithdrawalMicros: number | null;
  }>;
  fleetSummary: Array<{
    availableToLease: number;
    avgUptime: number;
    bestUptime: number;
    boundLicenses: number;
    flaggedLicenses: number;
    leased24h: number;
    leasedLicenses: number;
    leasedNotBonded: number;
    totalLicenses: number;
    ups7dMicros: number;
    ups24hMicros: number;
    ups30dMicros: number;
    worstUptime: number;
  }>;
  licenseDaily: Array<{ date: string; uptime: number; sumMicros: number; allocationCount: number; buckets: string[] }>;
  daily?: Array<{ date: string; amountMicros: string; allocationCount?: number | null }>;
  licensePerformance: Array<{
    licenseId?: string;
    nodeId?: string;
    alias?: string | null;
    leased: boolean;
    bound: boolean;
    flagged: boolean;
    uptime7d: number | null;
    ups24hMicros: number;
    ups7dMicros: number;
    ups30dMicros: number;
    upsAllMicros: number;
  }>;
};

export type DashboardWithdrawal = {
  date: string;
  amountMicros: string | null;
  source: string;
  status: string;
};

export type DashboardSummary = {
  source: "synthetic-fixture" | "upstream";
  token: { symbol: string | null; decimals: number | null };
  balanceMicros: string | null;
  pendingMicros: string | null;
  recordedMicros: string | null;
  rewardWindows?: { todayMicros: string | null; thisWeekMicros: string | null; last7DaysMicros: string | null };
  daily: Array<{ date: string; amountMicros: string | null; allocationCount?: number | null }>;
  withdrawals: DashboardWithdrawal[];
  licenseSummary: {
    totalLicensesCount: number;
    activeLicensesCount: number;
    leasedLicensesCount: number;
    boundLicensesCount: number;
    recentlyValidLicensesCount: number;
  } | null;
  bridge: {
    configuredChainCount: number | null;
    transitAssetCount: number | null;
    requestCount: number | null;
  };
};

export class BffClientError extends Error {
  readonly code: string;
  readonly status: number;
  readonly requestId?: string;

  constructor(code: string, status: number, requestId?: string) {
    super(code);
    this.name = "BffClientError";
    this.code = code;
    this.status = status;
    this.requestId = requestId;
  }
}

export async function readEnvelope<T>(path: string, fetcher: typeof fetch = fetch, signal?: AbortSignal, timeoutMs = 15000): Promise<ReadEnvelope<T>> {
  if (!path.startsWith("/api/") || path.includes("\\")) throw new BffClientError("BFF_PATH_INVALID", 400);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_READ_TIMEOUT_MS) throw new BffClientError("BFF_TIMEOUT_INVALID", 400);
  const controller = new AbortController();
  let timedOut = false;
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel();
  else signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  try {
    controller.signal.throwIfAborted();
    const response = await fetcher(path, {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
      headers: { accept: "application/json" },
    });

    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      if (controller.signal.aborted) throw error;
      throw new BffClientError("BFF_INVALID_JSON", 502);
    }
    if (!body || typeof body !== "object") throw new BffClientError("BFF_ENVELOPE_INVALID", response.status || 502);
    const envelope = body as Partial<ReadEnvelope<T>>;
    if (envelope.version !== 1 || envelope.route !== path.split("?")[0] || !READ_STATES.has(envelope.state as ReadState) || !Array.isArray(envelope.sources)) {
      const errorBody = body as { error?: { code?: string }; requestId?: string };
      throw new BffClientError(errorBody.error?.code ?? "BFF_ENVELOPE_INVALID", response.status || 502, errorBody.requestId ?? envelope.requestId);
    }
    const sourceIds = new Set<string>();
    for (const source of envelope.sources) {
      if (!source || typeof source !== "object" || typeof source.id !== "string" || !SOURCE_STATES.has(source.state) || sourceIds.has(source.id)) {
        throw new BffClientError("BFF_ENVELOPE_INVALID", 502, envelope.requestId);
      }
      sourceIds.add(source.id);
    }
    if ((envelope.state === "ok" || envelope.state === "partial") && envelope.data == null) throw new BffClientError("BFF_ENVELOPE_INVALID", 502, envelope.requestId);
    if (envelope.state === "unavailable" && envelope.data !== null) throw new BffClientError("BFF_ENVELOPE_INVALID", 502, envelope.requestId);
    // A disabled or gated read is intentionally represented as a structured
    // unavailable envelope with HTTP 503. Preserve that reason for the UI;
    // only non-envelope error bodies should collapse into a generic failure.
    if (!response.ok && envelope.state !== "unavailable") {
      throw new BffClientError("BFF_READ_FAILED", response.status, envelope.requestId);
    }
    return envelope as ReadEnvelope<T>;
  } catch (error) {
    if (timedOut) throw new BffClientError("BFF_READ_TIMEOUT", 504);
    if (signal?.aborted) throw error;
    if (error instanceof BffClientError) throw error;
    throw new BffClientError("BFF_NETWORK_ERROR", 503);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}

export function getBridgeConfig(fetcher?: typeof fetch, signal?: AbortSignal) {
  return readEnvelope<BridgeConfig>("/api/reference/bridge-config", fetcher, signal);
}

export function getKycCountries(fetcher?: typeof fetch, signal?: AbortSignal) {
  return readEnvelope<KycCountries>("/api/reference/kyc-countries", fetcher, signal);
}

export function getDashboardSummary(fetcher?: typeof fetch, signal?: AbortSignal) {
  return readEnvelope<DashboardSummary>("/api/dashboard/summary", fetcher, signal);
}

export function getLicensesOverview(page = 1, fetcher?: typeof fetch, signal?: AbortSignal) {
  return readEnvelope<LicensesOverview>(`/api/licenses?page=${page}`, fetcher, signal);
}

export function getLicensePendingRewards(fetcher?: typeof fetch, signal?: AbortSignal) {
  return readEnvelope<LicensePendingRewards>("/api/licenses/pending-rewards", fetcher, signal);
}

export function getBridgeOverview(fetcher?: typeof fetch, signal?: AbortSignal) {
  return readEnvelope<BridgeOverview>("/api/bridge", fetcher, signal);
}

export function getAccountStatus(fetcher?: typeof fetch, signal?: AbortSignal) {
  return readEnvelope<AccountStatus>("/api/account/status", fetcher, signal);
}

export function getStatisticsOverview(page = 1, fetcher?: typeof fetch, signal?: AbortSignal) {
  return readEnvelope<StatisticsOverview>(`/api/statistics?page=${page}`, fetcher, signal);
}

export function getRewardsWithdrawals(page = 1, fetcher?: typeof fetch, signal?: AbortSignal) {
  return readEnvelope<RewardsHistory>(`/api/rewards/withdrawals?page=${page}`, fetcher, signal);
}

export function getRewardsAllocations(page = 1, fetcher?: typeof fetch, signal?: AbortSignal) {
  return readEnvelope<RewardsHistory>(`/api/rewards/allocations?page=${page}`, fetcher, signal);
}
