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

export type LicenseMessage = {
  id: string;
  body: string;
  sentAt: string;
  readAt: string | null;
  isMine: boolean;
  readState: "read" | "unread" | "unknown";
};

export type LicenseMessagingData = {
  source: "upstream" | "synthetic-fixture";
  licenseId: string;
  alias: string | null;
  lease: { startAt: string | null; endAt: string | null };
  eligibility: {
    isEligible: boolean;
    reason: string;
    myOptedIn: boolean;
    theirOptedIn: boolean;
  };
  conversation: {
    createdAt: string | null;
    updatedAt: string | null;
    isArchived: boolean | null;
    myOptIn: boolean | null;
    theirOptIn: boolean | null;
    hasMore: boolean | null;
    unreadCount: number | null;
    messages: LicenseMessage[];
  } | null;
  fetchedAt: string;
};

export type MessageAssistState = "ready" | "hold" | "unavailable" | "no_action";
export type MessageAssistIntent = "uptime_status" | "maintenance" | "rewards" | "lease" | "general" | "sensitive_request";
export type MessageAssistEvidence = { label: string; value: string; source: string };
export type MessageAssistItem = {
  source: "upstream" | "synthetic-fixture";
  engine: "nodehub-policy-v1";
  state: MessageAssistState;
  licenseId: string;
  alias: string | null;
  intent: MessageAssistIntent;
  risk: "assist" | "review";
  confidence: "high" | "medium" | "none";
  summary: string;
  draft: string | null;
  reasonCode?: string;
  evidence: MessageAssistEvidence[];
  limitations: string[];
  latestMessageAt: string | null;
  context: { returnedMessageCount: number; consideredMessageCount: number; latestFrom: "ulo" | "you" | "none" };
  fetchedAt: string;
};

export type MessageAssistBatch = {
  source: "upstream" | "synthetic-fixture";
  scope: "current-page";
  page: number;
  limit: number;
  returnedCount: number;
  items: MessageAssistItem[];
  fetchedAt: string;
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

export function getLicenseMessaging(licenseId: string, page: number, fetcher?: typeof fetch, signal?: AbortSignal) {
  return readEnvelope<LicenseMessagingData>(`/api/licenses/messaging?licenseId=${encodeURIComponent(licenseId)}&page=${page}`, fetcher, signal);
}

const MESSAGE_ASSIST_STATES = new Set<MessageAssistState>(["ready", "hold", "unavailable", "no_action"]);
const MESSAGE_ASSIST_INTENTS = new Set<MessageAssistIntent>(["uptime_status", "maintenance", "rewards", "lease", "general", "sensitive_request"]);
const MESSAGE_ASSIST_CONFIDENCE = new Set<MessageAssistItem["confidence"]>(["high", "medium", "none"]);
const MESSAGE_ASSIST_SOURCES = new Set<MessageAssistItem["source"]>(["upstream", "synthetic-fixture"]);
const MESSAGE_ASSIST_CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validMessageAssistTime(value: unknown) {
  return value === null || (typeof value === "string" && Number.isFinite(Date.parse(value)));
}

function validMessageAssistString(value: unknown, maxLength = 5000) {
  return typeof value === "string" && value.length > 0 && value.length <= maxLength && !MESSAGE_ASSIST_CONTROL_CHARACTERS.test(value);
}

function validateMessageAssistItem(value: unknown): MessageAssistItem {
  if (!isRecord(value)) throw new BffClientError("MESSAGE_ASSIST_RESULT_INVALID", 502);
  const context = isRecord(value.context) ? value.context : null;
  const evidence = Array.isArray(value.evidence) ? value.evidence : null;
  const limitations = Array.isArray(value.limitations) ? value.limitations : null;
  const returnedMessageCount = context && Number.isSafeInteger(context.returnedMessageCount) ? context.returnedMessageCount as number : null;
  const consideredMessageCount = context && Number.isSafeInteger(context.consideredMessageCount) ? context.consideredMessageCount as number : null;
  if (!MESSAGE_ASSIST_SOURCES.has(value.source as MessageAssistItem["source"]) || value.engine !== "nodehub-policy-v1" || !MESSAGE_ASSIST_STATES.has(value.state as MessageAssistState) || typeof value.licenseId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value.licenseId) || (value.alias !== null && !validMessageAssistString(value.alias, 120)) || !MESSAGE_ASSIST_INTENTS.has(value.intent as MessageAssistIntent) || (value.risk !== "assist" && value.risk !== "review") || !MESSAGE_ASSIST_CONFIDENCE.has(value.confidence as MessageAssistItem["confidence"]) || !validMessageAssistString(value.summary, 500) || (value.draft !== null && !validMessageAssistString(value.draft)) || (value.reasonCode !== undefined && (typeof value.reasonCode !== "string" || !/^[A-Z0-9_]{1,80}$/.test(value.reasonCode))) || !evidence || evidence.length > 5 || evidence.some(entry => !isRecord(entry) || !validMessageAssistString(entry.label, 80) || !validMessageAssistString(entry.value, 240) || !validMessageAssistString(entry.source, 80)) || !limitations || limitations.length > 12 || limitations.some(entry => !validMessageAssistString(entry, 300)) || !validMessageAssistTime(value.latestMessageAt) || !context || returnedMessageCount === null || returnedMessageCount < 0 || consideredMessageCount === null || consideredMessageCount < 0 || !["ulo", "you", "none"].includes(context.latestFrom as string) || !validMessageAssistTime(value.fetchedAt)) {
    throw new BffClientError("MESSAGE_ASSIST_RESULT_INVALID", 502);
  }
  return value as MessageAssistItem;
}

function validateMessageAssistEnvelope<T>(envelope: ReadEnvelope<T>, validate: (value: unknown) => T) {
  if (envelope.data === null) return envelope;
  try { validate(envelope.data); }
  catch (error) { if (error instanceof BffClientError) throw error; throw new BffClientError("MESSAGE_ASSIST_RESULT_INVALID", 502, envelope.requestId); }
  return envelope;
}

function validateMessageAssistBatch(value: unknown): MessageAssistBatch {
  if (!isRecord(value)) throw new BffClientError("MESSAGE_ASSIST_RESULT_INVALID", 502);
  const page = value.page;
  const limit = value.limit;
  const returnedCount = value.returnedCount;
  const items = Array.isArray(value.items) ? value.items : null;
  const validPage = Number.isSafeInteger(page) ? page as number : null;
  const validLimit = Number.isSafeInteger(limit) ? limit as number : null;
  const validReturnedCount = Number.isSafeInteger(returnedCount) ? returnedCount as number : null;
  if (!MESSAGE_ASSIST_SOURCES.has(value.source as MessageAssistBatch["source"]) || value.scope !== "current-page" || validPage === null || validPage < 1 || validLimit === null || validLimit < 1 || validLimit > 12 || validReturnedCount === null || validReturnedCount < 0 || !items || items.length !== validReturnedCount || items.length > validLimit || !validMessageAssistTime(value.fetchedAt)) throw new BffClientError("MESSAGE_ASSIST_RESULT_INVALID", 502);
  for (const item of items) validateMessageAssistItem(item);
  return value as MessageAssistBatch;
}

export function getLicenseMessageAssist(licenseId: string, page: number, fetcher?: typeof fetch, signal?: AbortSignal) {
  const path = `/api/licenses/messaging/assist/draft?licenseId=${encodeURIComponent(licenseId)}&page=${page}`;
  return readEnvelope<MessageAssistItem>(path, fetcher, signal).then(envelope => validateMessageAssistEnvelope(envelope, validateMessageAssistItem));
}

export function getMessageAssistBatch(page = 1, limit = 12, fetcher?: typeof fetch, signal?: AbortSignal) {
  const path = `/api/licenses/messaging/assist/batch?page=${page}&limit=${limit}`;
  return readEnvelope<MessageAssistBatch>(path, fetcher, signal).then(envelope => validateMessageAssistEnvelope(envelope, validateMessageAssistBatch));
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

export type LicenseGroup = { id?: string; name?: string; licenseCount: number };

export type LicenseRecord = {
  id: string; alias?: string | null; isBound?: boolean | null; isLeased?: boolean | null; flagged?: boolean | null; attested?: boolean | null;
  nodeId?: string | null; deviceName?: string | null; isOnline?: boolean | null; uptime?: number | null; chainId?: number | null; inTransit?: boolean | null;
  activationStartAt?: string | null; activationEndAt?: string | null; leaseFrom?: string | null; leaseTo?: string | null; validationLastSuccessAt?: string | null; attestationTier?: string | null; flagReason?: string | null;
  distribution?: { unoPercentage: number; uloPercentage: number; source: "active-lease" | "license-default" } | null;
  /** Provider page at the captured 20-row boundary, used for a safe detail read. */
  sourcePage?: number;
};

export type LicenseDirectoryCoverage =
  | {
    state: "complete";
    strategy?: "provider-query";
    indexedCount: number | null;
    providerTotal: number | null;
    indexedAt: string;
    // A complete snapshot is on screen while a newer account index build runs.
    indexing?: { indexedCount: number; providerTotal: number | null };
  }
  | { state: "building"; indexedCount: number; providerTotal: number | null; indexedAt: null };
export type LicenseDirectoryStatus = "all" | "reporting" | "leased" | "bound" | "flagged" | "transit";
export type LicenseDirectoryFilters = { status?: LicenseDirectoryStatus; attestedOnly?: boolean; onlineOnly?: boolean; inTransitOnly?: boolean };
export type LicenseDirectoryCounts = Record<"all" | "reporting" | "leased" | "bound" | "flagged" | "transit", number | null>;
export type LicenseDirectorySearch = { source: "synthetic-fixture" | "upstream"; query: string; licenses: LicenseRecord[]; pagination: PageInfo; counts: LicenseDirectoryCounts; coverage: LicenseDirectoryCoverage; fetchedAt: string };
export type LicenseDirectoryGroups = { source: "synthetic-fixture" | "upstream"; query: string; groups: LicenseGroup[]; coverage: LicenseDirectoryCoverage; fetchedAt: string };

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
  groups: LicenseGroup[];
  licenses?: LicenseRecord[];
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

export type LicenseMessagePreview = {
  state: "preview";
  confirmationId: string;
  licenseId: string;
  alias: string | null;
  messageLength: number;
  expiresAt: string;
  confirmationRequired: true;
  readbackRequired: true;
  liveAccepted: boolean;
};

export type LicenseMessageResult = {
  state: "verified" | "unconfirmed";
  licenseId: string;
  alias?: string | null;
  messageId?: string;
  sentAt?: string;
  checkedAt?: string;
};

export class LicenseMessagingError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number) {
    super(code);
    this.name = "LicenseMessagingError";
    this.code = code;
    this.status = status;
  }
}

export function licenseMessagingErrorMessage(code: string) {
  const messages: Record<string, string> = {
    MESSAGE_ASSIST_IN_PROGRESS: "Draft preparation is already running for your account, possibly in another tab. Wait for it to finish before trying again.",
    PLAN_USAGE_LIMIT_REACHED: "Your monthly draft allowance has been reached. Review existing drafts or check your plan and usage in Settings.",
    SUBSCRIPTION_INACTIVE: "Your subscription is not active. Check Account & plan in Settings; signing in again will not fix a billing issue.",
    PLAN_NOT_CONFIGURED: "Your account plan is unavailable. Contact the NodeHub administrator before preparing more drafts.",
    TENANT_DIRECTORY_STORAGE_UNAVAILABLE: "Account storage is temporarily unavailable. No successful update was confirmed. Try again after service is restored.",
    MESSAGING_NO_ACTIVE_LEASE: "This license has no active lease, so there is no ULO to message.",
    MESSAGING_ELIGIBILITY_UNAVAILABLE: "NodeHub could not verify whether this license can be messaged.",
    MESSAGING_NOT_ELIGIBLE: "Messaging is not available for this license right now.",
    MY_OPT_IN_REQUIRED: "Enable your messaging preference in Unetwork before sending.",
    THEIR_OPT_IN_REQUIRED: "The ULO has disabled messaging for this lease.",
    MESSAGING_BLOCKED: "Messaging is blocked for this lease.",
    MESSAGING_TARGET_CHANGED: "The lease or conversation changed. Refresh and review the license again before sending.",
    MESSAGING_CONFIRMATION_INVALID: "This message review expired or was already used. Create a fresh review.",
    LIVE_MESSAGING_NOT_ACCEPTED: "Live messaging is not enabled for this local NodeHub session. No message was sent.",
    MESSAGING_BODY_INVALID: "Enter a message with 1–5000 characters. Control characters are not allowed.",
    MESSAGING_RATE_LIMITED: "Too many message requests. Wait a minute before trying again.",
    SIGN_IN_REQUIRED: "Your session ended. Sign in again to continue.",
  };
  return messages[code] ?? "NodeHub could not complete this message request. Refresh the license and try again.";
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
    if ((envelope.state === "unavailable" || envelope.state === "error") && envelope.data !== null) throw new BffClientError("BFF_ENVELOPE_INVALID", 502, envelope.requestId);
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

async function messagingCommand<T>(path: string, body: object, validate: (result: any) => T, signal?: AbortSignal, fetcher: typeof fetch = fetch): Promise<T> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel();
  else signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, 45000);
  try {
    controller.signal.throwIfAborted();
    const response = await fetcher(path, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
    });
    let result: any;
    try { result = await response.json(); } catch { throw new LicenseMessagingError("MESSAGING_RESULT_INVALID", response.status || 502); }
    if (!response.ok || result?.version !== 1 || result?.ok !== true) throw new LicenseMessagingError(result?.error?.code ?? "MESSAGING_REQUEST_FAILED", response.status || 502);
    return validate(result);
  } catch (error) {
    if (signal?.aborted) throw error;
    if (error instanceof LicenseMessagingError) throw error;
    throw new LicenseMessagingError("MESSAGING_REQUEST_FAILED", 503);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}

const safeMessagingId = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const safeMessagingTime = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value));

export function previewLicenseMessage(licenseId: string, page: number, body: string, signal?: AbortSignal, fetcher?: typeof fetch) {
  return messagingCommand<LicenseMessagePreview>("/api/licenses/messaging/send/preview", { licenseId, page, body }, result => {
    if (result.state !== "preview" || !safeMessagingId(result.licenseId) || result.licenseId !== licenseId || typeof result.alias !== "string" && result.alias !== null || !Number.isSafeInteger(result.messageLength) || result.messageLength < 1 || result.messageLength > 5000 || typeof result.confirmationId !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(result.confirmationId) || !safeMessagingTime(result.expiresAt) || result.confirmationRequired !== true || result.readbackRequired !== true || typeof result.liveAccepted !== "boolean") throw new LicenseMessagingError("MESSAGING_RESULT_INVALID", 502);
    return result as LicenseMessagePreview;
  }, signal, fetcher);
}

export function confirmLicenseMessage(confirmationId: string, licenseId: string, signal?: AbortSignal, fetcher?: typeof fetch) {
  return messagingCommand<LicenseMessageResult>("/api/licenses/messaging/send/confirm", { confirmationId }, result => {
    if ((result.state !== "verified" && result.state !== "unconfirmed") || !safeMessagingId(result.licenseId) || result.licenseId !== licenseId) throw new LicenseMessagingError("MESSAGING_RESULT_INVALID", 502);
    if (result.state === "verified" && (!safeMessagingId(result.messageId) || !safeMessagingTime(result.sentAt) || !safeMessagingTime(result.checkedAt))) throw new LicenseMessagingError("MESSAGING_RESULT_INVALID", 502);
    if (result.state === "unconfirmed" && result.checkedAt !== undefined) throw new LicenseMessagingError("MESSAGING_RESULT_INVALID", 502);
    return result as LicenseMessageResult;
  }, signal, fetcher);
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

export function getLicenseDirectorySearch(query: string, page = 1, pageSize = 100, leasedOnly = false, filters: LicenseDirectoryFilters = {}, fetcher?: typeof fetch, signal?: AbortSignal) {
  const params = new URLSearchParams({ q: query, page: String(page), pageSize: String(pageSize) });
  if (leasedOnly) params.set("leasedOnly", "true");
  if (filters.status && filters.status !== "all") params.set("status", filters.status);
  if (filters.attestedOnly) params.set("attestedOnly", "true");
  if (filters.onlineOnly) params.set("onlineOnly", "true");
  if (filters.inTransitOnly) params.set("inTransitOnly", "true");
  return readEnvelope<LicenseDirectorySearch>(`/api/licenses/search?${params.toString()}`, fetcher, signal, 120000);
}

export function getLicenseDirectoryGroups(query = "", fetcher?: typeof fetch, signal?: AbortSignal) {
  const params = query ? `?q=${encodeURIComponent(query)}` : "";
  return readEnvelope<LicenseDirectoryGroups>(`/api/licenses/groups${params}`, fetcher, signal, 120000);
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
