import { createDailyAllocationScan, parseDailyAllocationBatch, parseDailyAllocations, type DailyAllocations } from "./daily-allocations.ts";
import type { EarningLicenseSnapshot } from "./earning-license-series";
import { readOwnerHistory, type OwnerRewardsPage } from "./license-owner-history.ts";
import { validSupportData, validSupportWindow } from "./support-data.ts";

export type ReadState = "ok" | "unavailable" | "partial" | "error";
export type SourceState = "unverified" | "unavailable" | "ok" | "error";
const MAX_READ_TIMEOUT_MS = 120000;
// One allocation scan is a walk, not a single read: the provider's own page cap
// means a large account needs many bounded batches. These two bounds are the
// whole cost model. `DAILY_ALLOCATION_SCAN_MS` is ONE global deadline for the
// entire walk — computed once, inherited by every batch and by the single
// allowed retry, so a retried walk can never spend more than 15 minutes in
// total. The batch ceiling only stops a pathological walk whose offsets stop
// making progress; it is deliberately far above the ~1000 batches a 200k-row
// account needs when the provider clamps pages to 25 rows and the route batches
// eight pages per request. Neither bound ever shortens the report: exhausting
// either one fails the read so the chart falls back, rather than publishing a
// partial series.
const DAILY_ALLOCATION_SCAN_MS = 900000;
const DAILY_ALLOCATION_BATCH_LIMIT = 10000;
// Retrying is only ever worth it when the server rejected the walk itself rather
// than the data: the read instant aged out, drifted, or a head changed under a
// stateless continuation. Everything else is a failed read.
const DAILY_ALLOCATION_RETRY_CODES = new Set(["DAILY_ALLOCATIONS_ASOF_STALE", "DAILY_ALLOCATIONS_ASOF_FUTURE", "DAILY_ALLOCATIONS_DRIFT"]);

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

export type LicensePendingUnlock = {
  amountMicros: string;
  allocationCount: number;
  // "unknown" means the provider did not report a verifiable availability
  // timestamp for every pending allocation, so no date or locked amount is
  // claimed.
  unlockState: "scheduled" | "none" | "unknown";
  nextUnlockAt: string | null;
  nextUnlockAmountMicros: string | null;
  /** Null until the provider exposes an explicit lock-state contract. */
  lockedMicros: string | null;
};

export type LicensePendingRewards = {
  source: "upstream" | "synthetic-fixture";
  coverage: "complete";
  allocationCount: number;
  pendingByLicense: Record<string, string>;
  pendingUnlocks?: {
    observedAt: string;
    byLicense: Record<string, LicensePendingUnlock>;
  };
  fetchedAt?: string;
};

export type LicenseHistoryData = {
  source: "upstream" | "synthetic-fixture";
  licenseId: string;
  startDate: string;
  endDate: string;
  days: number;
  daily: Array<{ date: string; uptime: number | null; amountMicros: string; allocationCount: number; buckets: string[] }>;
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
  sendingEnabled?: boolean;
  deliveryUnconfirmed?: boolean;
  deliveryReceipt?: { messageId: string; sentAt: string; body: string };
  replyAssist?: { mode: "model" | "legacy"; provider: string; model: string };
  licenseId: string;
  conversationRef: string | null;
  draftScope: string | null;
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

export type SupportRun = {
  runId: string; scopeId: string; conversationRef: string; licenseId: string;
  parentRunId: string | null; latestMessageId: string | null; unansweredMessageIds: string[];
  historyPartial: boolean;
  historyWindow?: import("./support-data").SupportWindow;
  dataView?: import("./support-data").SupportDataView | null;
  availability: "generated" | "unavailable" | "no_reply";
  reviewReasons: string[]; deliveryPermission: "manual_send" | "copy_only" | "prohibited";
  customerDraft: string | null; summary: string; reason: string | null;
    provenance: { provider?: string; modelVersion?: string; knowledgeVersion?: string; usage?: unknown; toneCheck?: { enthusiastic: boolean; sympathetic: boolean; naturalSpokenEnglish: boolean; personableCare: boolean; revised: boolean } | null; policyVersionIds?: string[]; evidenceIds?: string[] } | null;
  approvedAt: string | null; copiedAt: string | null; verifiedSentAt: string | null;
  decision: string | null; finalReply: string | null; createdAt: string; updatedAt: string;
};

export type MessageAssistState = "ready" | "hold" | "unavailable" | "no_action" | "escalation";
export type MessageAssistIntent = "uptime_status" | "troubleshooting" | "device_setup" | "maintenance" | "rewards" | "lease" | "general" | "sensitive_request" | "escalation";
export type MessageAssistEvidence = { label: string; value: string; source: string };
/** Facts only the ULO can supply; NodeHub never invents a value for these. */
export type MessageAssistEscalationFact =
  | "account_email"
  | "license_id"
  | "device_or_app_version"
  | "country_or_carrier"
  | "issue_start"
  | "steps_attempted"
  | "screenshot_or_transaction_reference";
export type MessageAssistEscalation = {
  recommended: true;
  destination: "support@unetwork.io";
  reasonCode: string;
  /** Provider-verified facts only, projected from the same bounded evidence set. */
  verifiedFacts: Array<{ label: string; value: string }>;
  requestedFacts: MessageAssistEscalationFact[];
};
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
  /** Present only when `state` is "escalation"; no draft is generated for it. */
  escalation?: MessageAssistEscalation;
  evidence: MessageAssistEvidence[];
  limitations: string[];
  latestMessageAt: string | null;
  context: { returnedMessageCount: number; consideredMessageCount: number; latestFrom: "ulo" | "you" | "none" };
  fetchedAt: string;
  /** Normalized TypeSafe/Jev decision when the Support Brain prepared this item. */
  decision?: SupportDecision | null;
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

export type MessageScanCoverage = {
  state: "complete" | "partial" | "unavailable";
  source: string | null;
  reason: string | null;
  discoveredAt: string | null;
};
export type MessageScanRun = {
  nextCursor?: string | null;
  tenantId: string;
  runId: string;
  startedBy: string;
  startedAt: string;
  completedAt: string | null;
  updatedAt: string;
  state: "running" | "completed" | "partial" | "failed";
  mode: string;
  coverage: MessageScanCoverage;
  candidateCount: number;
  processedCount: number;
  draftCount: number;
  reviewCount: number;
  escalationCount: number;
  noActionCount: number;
  failureCount: number;
  skippedCount: number;
  errorCode: string | null;
};
export type MessageScanItem = {
  tenantId: string;
  runId: string;
  supportRunId: string | null;
  dedupeKey: string;
  providerMessageId: string | null;
  conversationId: string | null;
  licenseId: string | null;
  alias: string | null;
  unreadCount: number;
  latestActivityAt: string | null;
  state: "drafts_ready" | "needs_you" | "waiting";
  summary: string;
  draft: string | null;
  reasonCode: string | null;
  decision: SupportDecision | null;
  source: string | null;
  candidate: Record<string, unknown>;
  attempts: number;
  failureCode: string | null;
  createdAt: string;
  updatedAt: string;
};
export type MessageScanResult = { run: MessageScanRun; items: MessageScanItem[] };

export type AutomationKind = "reward_review" | "message_triage";
export type AutomationPreferences = {
  tenantId: string;
  rewardReviewEnabled: boolean;
  messageTriageEnabled: boolean;
  uptimeThresholdBasisPoints: number;
  rewardThresholdMicros: string;
  updatedAt: string;
};
export type AutomationRun = {
  tenantId: string;
  runId: string;
  kind: AutomationKind;
  scheduleKey: string;
  reportingDate: string | null;
  uptimeThresholdBasisPoints: number | null;
  rewardThresholdMicros: string | null;
  state: "queued" | "running" | "completed" | "partial" | "failed" | "paused";
  startedBy: string;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  totalLicenses: number | null;
  evaluatedCount: number;
  notEvaluatedCount: number;
  qualifyingCount: number;
  failureCount: number;
  errorCode: string | null;
  sourceRunId?: string | null;
};
export type AutomationStatus = {
  executionAvailable: boolean;
  executionContext: "account" | "isolated-beta";
  executionGateCode: "BETA_AUTOMATION_NOT_CONNECTED" | null;
  preferences: AutomationPreferences;
  providerSemanticsVerified: boolean;
  providerGateCode: string | null;
  connectionStatus: "connected" | "reconnect_required";
  lastSuccessfulRun: AutomationRun | null;
  nextRewardRun: string | null;
  nextMessageRun: string | null;
  latestRewardRun: AutomationRun | null;
  latestMessageRun: AutomationRun | null;
  recentRuns: AutomationRun[];
};
export type RewardReviewEvidence = {
  evidenceId?: string;
  runId?: string;
  caseId: string;
  licenseId: string;
  alias: string | null;
  reportingDate: string;
  state: "qualifies" | "recovered" | "observed" | "not_evaluated";
  uptime: number | null;
  uptimeThresholdBasisPoints: number;
  rewardThresholdMicros: string;
  ownerRewardMicros: string | null;
  observedAt: string;
  failureCode?: string | null;
  firstOccurrence: string;
  latestOccurrence: string;
};
export type RewardReviewCase = {
  tenantId: string;
  caseId: string;
  licenseId: string;
  alias: string | null;
  state: "open" | "resolved" | "dismissed";
  firstOccurrence: string;
  latestOccurrence: string;
  supportStatus: "unreported" | "waiting" | "responded";
  supportResponse: string | null;
  supportResponseAt: string | null;
  measuredRecovery: "not_established" | "recovered";
  recoveryDate: string | null;
  firstMarkedSentAt: string | null;
  lastMarkedSentAt: string | null;
  createdAt: string;
  updatedAt: string;
  evidence?: RewardReviewEvidence[];
  latestEvidence?: RewardReviewEvidence | null;
};
export type RewardReviewDraft = {
  tenantId: string;
  draftId: string;
  reportingDate: string;
  uptimeThresholdBasisPoints: number;
  rewardThresholdMicros: string;
  kind: "initial" | "follow_up";
  version: number;
  recipient: string;
  subject: string;
  body: string;
  caseIds: string[];
  evidence: RewardReviewEvidence[];
  caseCount?: number;
  evidenceCount?: number;
  state: "draft" | "marked_sent";
  evidenceStale: boolean;
  markedSentAt: string | null;
  markedSentBy: string | null;
  createdAt: string;
  updatedAt: string;
};
export type RewardReviewDashboard = { status: AutomationStatus; cases: RewardReviewCase[]; drafts: RewardReviewDraft[] };
export type RewardReviewSummary = { openCaseCount: number; unreportedCaseCount: number; waitingForSupportCount: number; latestRun: AutomationRun | null; providerSemanticsVerified: boolean; providerGateCode: string | null };

export type SupportBrainContextMessage = {
  id: string;
  body: string;
  sentAt: string;
  isMine: boolean;
};
export type SupportBrainContext = {
  tenantId: string;
  threadId: string;
  conversationId: string | null;
  licenseId: string | null;
  participantIdentity: string | null;
  recentMessages: SupportBrainContextMessage[];
  durableSummary: {
    issueHistory: string[];
    troubleshooting: string[];
    commitments: string[];
    escalationStatus: string;
    unresolvedIssue: string | null;
    text: string;
  };
  unresolvedIssue: string | null;
  previousGuidance: string | null;
  supportTicketNumber: string | null;
  lastOperatorResponse: string | null;
  latestInboundMessageId: string | null;
  latestInboundAt: string | null;
  lastProcessedMessageId: string | null;
  updatedAt: string;
};
export type SupportBrainDraft = {
  version: 1;
  source: "support-brain";
  state: "ready" | "hold" | "unavailable";
  context: SupportBrainContext;
  intent: string;
  summary: string;
  draft: string | null;
  confidence: "high" | "medium" | "low" | "none";
  escalationRecommendation: { recommended: boolean; reason: string | null };
  missingFacts: string[];
  decision: SupportDecision | null;
  provenance: {
    provider: string;
    modelVersion: string;
    policyVersionIds: string[];
    evidenceIds: string[];
    retrievedExampleIds: string[];
    inputMessageId: string | null;
    generatedAt: string;
    classification: Record<string, unknown>;
    draftId: string;
  };
  decisionDetails: {
    policy: Array<Record<string, unknown>>;
    evidence: Array<Record<string, unknown>>;
    examples: Array<Record<string, unknown>>;
  };
};
export type SupportDecision = {
  route: "ready" | "review" | "escalation" | "no_action" | "blocked";
  intent: string;
  risk: number | null;
  confidence: "high" | "medium" | "low" | "none";
  deterministicRules: string[];
  jev: Record<string, unknown>;
  policyVersion: string;
  reason: string | null;
  evaluatedAt: string;
};
export type SupportBrainFeedback = {
  version: 1;
  state: "approved" | "rejected";
  decision: "approved_unchanged" | "approved_edited" | "rejected";
  draftId: string;
  exampleId: string | null;
  eligibleForRetrieval: boolean;
};

export type EarningLicenseCounts = {
  source: "upstream" | "synthetic-fixture"; totalLicenses: number; last24h: number; last7Days: number; last30Days: number;
  coverage: "complete"; basis: "positive-net-rewards"; startedAt: string; fetchedAt: string;
  history?: EarningLicenseSnapshot[];
};

export type FleetPerformanceScan = {
  source: "upstream" | "synthetic-fixture";
  totalLicenses: number;
  coverage: "complete";
  startedAt: string;
  fetchedAt: string;
  rows: Array<StatisticsOverview["licensePerformance"][number]>;
  metadataCoverage?: { groups: "complete" | "partial"; code?: string };
};

export function getEarningLicenseCounts(fetcher?: typeof fetch, signal?: AbortSignal) {
  return readEnvelope<EarningLicenseCounts>("/api/statistics/earning-licenses", fetcher, signal, 110000);
}

export function getFleetPerformanceScan(fetcher?: typeof fetch, signal?: AbortSignal) {
  return readEnvelope<FleetPerformanceScan>("/api/statistics/fleet-performance", fetcher, signal, 110000);
}

/**
 * Per-UTC-day allocation totals, pending split, and unique earning-license
 * counts for the account.
 *
 * The provider charges a page limit per request, so a lifetime scan is returned
 * as bounded batches rather than one payload. This walker follows the route's
 * own `nextOffset` until the scan reports itself complete, then publishes the
 * merged report and nothing else: a failed, drifting, duplicated, or timed-out
 * walk is an error the caller falls back from, never a short series drawn as if
 * it were the whole account. A fixture account may still answer the finished
 * report in one shot, and that shape is accepted unchanged.
 */
export async function getDailyAllocations(fetcher: typeof fetch = fetch, signal?: AbortSignal, options?: { stopBefore?: string | null; onProven?: (data: DailyAllocations) => void }): Promise<ReadEnvelope<DailyAllocations>> {
  const path = "/api/rewards/daily-allocations";
  // One deadline for the head read, every batch, and the single retry.
  const deadline = Date.now() + DAILY_ALLOCATION_SCAN_MS;
  // Each request gets the rest of the scan budget, capped by the per-request
  // ceiling. An exhausted budget throws before any fetch is issued, so a spent
  // walk can never buy time with a degenerate minimum timeout.
  const budget = () => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new BffClientError("DAILY_ALLOCATIONS_TIMEOUT", 504);
    return Math.min(MAX_READ_TIMEOUT_MS, remaining);
  };
  // A batch is only usable when the envelope itself is fully healthy. A batch
  // body inside a partial or degraded envelope would otherwise be merged and
  // then republished under the opening envelope's `ok` state, which would hide a
  // source that stopped answering mid-walk.
  const batchEnvelopeOk = (envelope: ReadEnvelope<unknown>) => envelope.state === "ok" && envelope.sources.every(source => source.state === "ok");
  const walk = async () => {
    const opening = await readEnvelope<unknown>(path, fetcher, signal, budget());
    // A gated or disabled read is a structured unavailable envelope: keep it, so
    // the dashboard falls back to the provider's daily statistics.
    if (opening.data === null) return opening as ReadEnvelope<DailyAllocations>;
    // A finished report in a partial envelope stays the caller's fallback: it is
    // not walking batches, so it cannot hide a mid-walk source loss.
    const whole = parseDailyAllocations(opening.data);
    if (whole) return { ...opening, data: whole };
    if (!batchEnvelopeOk(opening)) throw new BffClientError("DAILY_ALLOCATIONS_INCOMPLETE", 503, opening.requestId);
    // The scan is merged as it arrives, so a repeated or drifting batch stops
    // the walk before another request instead of being validated at the end.
    const scan = createDailyAllocationScan();
    let requestId = opening.requestId;
    let raw = opening.data;
    const provenOrThrow = (error: unknown): ReadEnvelope<DailyAllocations> => {
      const proven = scan.provenLicenses();
      if (proven) return { ...opening, data: proven };
      throw error;
    };
    for (let batches = 0; ; batches += 1) {
      const page = parseDailyAllocationBatch(raw);
      if (!page || !scan.accept(page)) return provenOrThrow(new BffClientError("DAILY_ALLOCATIONS_INVALID", 502, requestId));
      if (page.coverage.state === "complete") break;
      const proven = scan.provenLicenses();
      const frontier = scan.frontierDay();
      if (proven) options?.onProven?.(proven);
      // Closed days already in hand are enough. The rest of the account history
      // does not change those license counts, so the walk stops there.
      if (options?.stopBefore && frontier && frontier < options.stopBefore && proven) return { ...opening, data: proven };
      // The offset has to advance every batch, so this ceiling only ever stops a
      // pathological walk. The scan budget (checked in `budget`) and the 200k
      // row ceiling in the accumulator are the real limits.
      if (batches + 1 >= DAILY_ALLOCATION_BATCH_LIMIT) return provenOrThrow(new BffClientError("DAILY_ALLOCATIONS_TOO_LARGE", 504, requestId));
      const query = new URLSearchParams({
        offset: String(page.coverage.nextOffset),
        anchor: page.coverage.anchor,
        asOf: page.coverage.fetchedAt,
        pageSize: String(page.coverage.pageSize),
      });
      let next: ReadEnvelope<unknown>;
      try {
        next = await readEnvelope<unknown>(`${path}?${query.toString()}`, fetcher, signal, budget());
      } catch (error) {
        return provenOrThrow(error);
      }
      // Losing a batch mid-walk, or only getting a degraded envelope for it, is
      // an incomplete scan rather than a partial account.
      if (next.data === null || !batchEnvelopeOk(next)) return provenOrThrow(new BffClientError("DAILY_ALLOCATIONS_INCOMPLETE", 503, next.requestId));
      requestId = next.requestId;
      raw = next.data;
    }
    const merged = scan.finish();
    if (!merged) throw new BffClientError("DAILY_ALLOCATIONS_INVALID", 502, requestId);
    return { ...opening, data: merged } as ReadEnvelope<DailyAllocations>;
  };
  try {
    return await walk();
  } catch (error) {
    // The route serves a stale or future read instant, or a head that moved under
    // a stateless continuation, as its own error code. One fresh head read
    // restarts the walk with a new anchor — but only while that retry still fits
    // inside the single global deadline and the caller has not cancelled. A
    // second failure, or any other code, means the chart falls back to the
    // provider's daily statistics with nothing published.
    if (error instanceof BffClientError && DAILY_ALLOCATION_RETRY_CODES.has(error.code) && !signal?.aborted && Date.now() < deadline) {
      return await walk();
    }
    throw error;
  }
}

export function getLicenseHistory(licenseId: string, days = 30, fetcher?: typeof fetch, signal?: AbortSignal) {
  return readEnvelope<LicenseHistoryData>(`/api/licenses/history?licenseId=${encodeURIComponent(licenseId)}&days=${days}`, fetcher, signal);
}

export function getLicenseOwnerHistory(licenseId: string, days = 30, fetcher?: typeof fetch, signal?: AbortSignal) {
  const deadline = Date.now() + MAX_READ_TIMEOUT_MS;
  return readOwnerHistory(licenseId, days, page => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new BffClientError("BFF_TIMEOUT", 408);
    return readEnvelope<OwnerRewardsPage>(`/api/licenses/owner-rewards?licenseId=${encodeURIComponent(licenseId)}&days=${days}&page=${page}`, fetcher, signal, Math.min(15000, remaining));
  }, signal);
}

export function getLicenseManagement(licenseId: string, page: number, fetcher?: typeof fetch, signal?: AbortSignal) {
  return readEnvelope<LicenseManagementData>(`/api/licenses/management?licenseId=${encodeURIComponent(licenseId)}&page=${page}`, fetcher, signal);
}

export function getLicenseMessaging(licenseId: string, page: number, fetcher?: typeof fetch, signal?: AbortSignal, conversationId?: string) {
  return readEnvelope<LicenseMessagingData>(`/api/licenses/messaging?licenseId=${encodeURIComponent(licenseId)}&page=${page}${conversationId ? `&conversationId=${encodeURIComponent(conversationId)}` : ""}`, fetcher, signal).then(envelope => {
    if (envelope.data && Object.hasOwn(envelope.data, "deliveryUnconfirmed") && typeof envelope.data.deliveryUnconfirmed !== "boolean") throw new LicenseMessagingError("MESSAGING_RESULT_INVALID", 502);
    const receipt = envelope.data?.deliveryReceipt;
    if (receipt !== undefined && (!receipt || Object.keys(receipt).sort().join(",") !== "body,messageId,sentAt" || typeof receipt.messageId !== "string" || !receipt.messageId || receipt.messageId.length > 256 || typeof receipt.sentAt !== "string" || !Number.isFinite(Date.parse(receipt.sentAt)) || typeof receipt.body !== "string" || !receipt.body.trim() || receipt.body.length > 5000)) throw new LicenseMessagingError("MESSAGING_RESULT_INVALID", 502);
    return envelope;
  });
}

const MESSAGE_ASSIST_STATES = new Set<MessageAssistState>(["ready", "hold", "unavailable", "no_action", "escalation"]);
const MESSAGE_ASSIST_INTENTS = new Set<MessageAssistIntent>(["uptime_status", "troubleshooting", "device_setup", "maintenance", "rewards", "lease", "general", "sensitive_request", "escalation"]);
const MESSAGE_ASSIST_CONFIDENCE = new Set<MessageAssistItem["confidence"]>(["high", "medium", "none"]);
const MESSAGE_ASSIST_SOURCES = new Set<MessageAssistItem["source"]>(["upstream", "synthetic-fixture"]);
const MESSAGE_ASSIST_ESCALATION_DESTINATION = "support@unetwork.io";
const MESSAGE_ASSIST_ESCALATION_FACTS = new Set<MessageAssistEscalationFact>(["account_email", "license_id", "device_or_app_version", "country_or_carrier", "issue_start", "steps_attempted", "screenshot_or_transaction_reference"]);
const MESSAGE_ASSIST_SAFE_CODE = /^[A-Z0-9_]{1,80}$/;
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

// Escalation is the one assist result that must never carry a draft: the
// operator composes the message that goes to official support. The payload is
// therefore validated as a unit with the item it belongs to, so a state of
// "escalation" without metadata, or metadata without that state, fails closed.
function validMessageAssistEscalation(value: unknown) {
  if (!isRecord(value) || value.recommended !== true || value.destination !== MESSAGE_ASSIST_ESCALATION_DESTINATION) return false;
  if (typeof value.reasonCode !== "string" || !MESSAGE_ASSIST_SAFE_CODE.test(value.reasonCode)) return false;
  const verifiedFacts = Array.isArray(value.verifiedFacts) ? value.verifiedFacts : null;
  if (!verifiedFacts || verifiedFacts.length > 5) return false;
  if (verifiedFacts.some(fact => !isRecord(fact) || !validMessageAssistString(fact.label, 80) || !validMessageAssistString(fact.value, 240))) return false;
  const requestedFacts = Array.isArray(value.requestedFacts) ? value.requestedFacts : null;
  if (!requestedFacts || requestedFacts.length < 1 || requestedFacts.length > MESSAGE_ASSIST_ESCALATION_FACTS.size) return false;
  return requestedFacts.every(fact => typeof fact === "string" && MESSAGE_ASSIST_ESCALATION_FACTS.has(fact as MessageAssistEscalationFact));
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
  if (value.escalation === undefined) {
    if (value.state === "escalation") throw new BffClientError("MESSAGE_ASSIST_RESULT_INVALID", 502);
  } else if (value.state !== "escalation" || value.intent !== "escalation" || value.draft !== null || !validMessageAssistEscalation(value.escalation)) {
    throw new BffClientError("MESSAGE_ASSIST_RESULT_INVALID", 502);
  }
  const flaggedDraft = value.state === "hold" && value.risk === "review" && value.reasonCode === "LICENSE_FLAGGED"
    && value.intent !== "sensitive_request" && value.intent !== "escalation" && value.confidence !== "none";
  if ((value.state === "ready" && (value.draft === null || value.risk !== "assist" || value.confidence === "none" || value.intent === "sensitive_request" || value.reasonCode === "LICENSE_FLAGGED"))
    || (value.draft !== null && value.state !== "ready" && !flaggedDraft)
    || (value.draft !== null && (context.latestFrom !== "ulo" || consideredMessageCount === 0))
    || consideredMessageCount > returnedMessageCount || consideredMessageCount > 8 || returnedMessageCount > 100) {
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

export function getLicenseMessageAssist(licenseId: string, page: number, fetcher?: typeof fetch, signal?: AbortSignal, conversationId?: string) {
  const path = `/api/licenses/messaging/assist/draft?licenseId=${encodeURIComponent(licenseId)}&page=${page}${conversationId ? `&conversationId=${encodeURIComponent(conversationId)}` : ""}`;
  return readEnvelope<MessageAssistItem>(path, fetcher, signal).then(envelope => {
    const validated = validateMessageAssistEnvelope(envelope, validateMessageAssistItem);
    if (validated.data && validated.data.licenseId !== licenseId) throw new BffClientError("MESSAGE_ASSIST_RESULT_INVALID", 502);
    return validated;
  });
}

export function getMessageAssistBatch(page = 1, limit = 12, fetcher?: typeof fetch, signal?: AbortSignal) {
  const path = `/api/licenses/messaging/assist/batch?page=${page}&limit=${limit}`;
  return readEnvelope<MessageAssistBatch>(path, fetcher, signal).then(envelope => validateMessageAssistEnvelope(envelope, validateMessageAssistBatch));
}

function validateMessageScanResult(value: unknown): MessageScanResult {
  if (!isRecord(value) || !isRecord(value.run) || !Array.isArray(value.items)) throw new BffClientError("MESSAGE_SCAN_RESULT_INVALID", 502);
  const run = value.run;
  const coverage = isRecord(run.coverage) ? run.coverage : null;
  if (typeof run.tenantId !== "string" || typeof run.runId !== "string" || typeof run.startedAt !== "string" || typeof run.updatedAt !== "string" || !["running", "completed", "partial", "failed"].includes(String(run.state)) || !coverage || !["complete", "partial", "unavailable"].includes(String(coverage.state)) || !Number.isSafeInteger(run.candidateCount) || !Number.isSafeInteger(run.processedCount)) throw new BffClientError("MESSAGE_SCAN_RESULT_INVALID", 502);
  if (run.nextCursor != null && (typeof run.nextCursor !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(run.nextCursor))) throw new BffClientError("MESSAGE_SCAN_RESULT_INVALID", 502);
  for (const item of value.items) {
    if (!isRecord(item) || typeof item.tenantId !== "string" || typeof item.runId !== "string" || typeof item.dedupeKey !== "string" || !["drafts_ready", "needs_you", "waiting"].includes(String(item.state)) || typeof item.summary !== "string" || !Number.isSafeInteger(item.unreadCount)) throw new BffClientError("MESSAGE_SCAN_RESULT_INVALID", 502);
  }
  return value as MessageScanResult;
}

async function messageScanRequest(path: string, method: "GET" | "POST", body: object | undefined, fetcher: typeof fetch = fetch, signal?: AbortSignal): Promise<MessageScanResult> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel(); else signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, 120000);
  try {
    controller.signal.throwIfAborted();
    const response = await fetcher(path, { method, credentials: "same-origin", cache: "no-store", signal: controller.signal, headers: body ? { "content-type": "application/json", accept: "application/json" } : { accept: "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    let result: any;
    try { result = await response.json(); } catch { throw new BffClientError("MESSAGE_SCAN_RESULT_INVALID", response.status || 502); }
    if (!response.ok || result?.version !== 1 || result?.ok !== true || !result?.data) throw new BffClientError(result?.error?.code ?? "MESSAGE_SCAN_REQUEST_FAILED", response.status || 502);
    return validateMessageScanResult(result.data);
  } catch (error) {
    if (signal?.aborted) throw error;
    if (error instanceof BffClientError) throw error;
    throw new BffClientError("MESSAGE_SCAN_REQUEST_FAILED", 503);
  } finally {
    clearTimeout(timer); signal?.removeEventListener("abort", cancel);
  }
}

export function startMessageScan(fetcher?: typeof fetch, signal?: AbortSignal) {
  return messageScanRequest("/api/licenses/messaging/scan", "POST", {}, fetcher, signal);
}

export function continueMessageScan(runId: string, fetcher?: typeof fetch, signal?: AbortSignal) {
  return messageScanRequest("/api/licenses/messaging/scan", "POST", { runId }, fetcher, signal);
}

export function getMessageScanStatus(runId: string, fetcher?: typeof fetch, signal?: AbortSignal) {
  return messageScanRequest(`/api/licenses/messaging/scan/status?runId=${encodeURIComponent(runId)}`, "GET", undefined, fetcher, signal);
}

export function retryMessageScan(runId: string, fetcher?: typeof fetch, signal?: AbortSignal) {
  return messageScanRequest("/api/licenses/messaging/scan/retry", "POST", { runId }, fetcher, signal);
}

const AUTOMATION_TIMEOUT_MS = 30000;

async function automationRequest<T>(path: string, method: "GET" | "POST", body?: object, fetcher: typeof fetch = fetch, signal?: AbortSignal): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel();
  else signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, AUTOMATION_TIMEOUT_MS);
  try {
    controller.signal.throwIfAborted();
    const response = await fetcher(path, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
      headers: body ? { "content-type": "application/json", accept: "application/json" } : { accept: "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    let result: any;
    try { result = await response.json(); } catch { throw new BffClientError("AUTOMATION_RESULT_INVALID", response.status || 502); }
    const route = path.split("?", 1)[0];
    const sourcesValid = result?.sources === undefined || (Array.isArray(result.sources) && result.sources.every((source: any) => source && typeof source.id === "string" && source.state === "ok"));
    if (!response.ok || result?.version !== 1 || result?.route !== route || result?.state !== "ok" || result?.data === null || result?.data === undefined || !sourcesValid) {
      throw new BffClientError(result?.error?.code ?? "AUTOMATION_RESULT_INVALID", response.status || 502, result?.requestId);
    }
    return result.data as T;
  } catch (error) {
    if (timedOut) throw new BffClientError("BFF_READ_TIMEOUT", 504);
    if (signal?.aborted) throw error;
    if (error instanceof BffClientError) throw error;
    throw new BffClientError("AUTOMATION_NETWORK_ERROR", 503);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}

export function getAutomationStatus(fetcher?: typeof fetch, signal?: AbortSignal) {
  return automationRequest<AutomationStatus>("/api/automation/status", "GET", undefined, fetcher, signal).then(parseAutomationStatus);
}

export function parseAutomationStatus(value: AutomationStatus): AutomationStatus {
  if (!value || typeof value.executionAvailable !== "boolean"
    || !["account", "isolated-beta"].includes(value.executionContext)
    || (value.executionContext === "isolated-beta"
      ? value.executionAvailable !== false || value.executionGateCode !== "BETA_AUTOMATION_NOT_CONNECTED" || value.nextRewardRun !== null || value.nextMessageRun !== null
      : value.executionAvailable !== true || value.executionGateCode !== null)
    || !value.preferences || !Array.isArray(value.recentRuns)
    || !["connected", "reconnect_required"].includes(value.connectionStatus)
    || typeof value.providerSemanticsVerified !== "boolean") throw new BffClientError("AUTOMATION_RESULT_INVALID", 502);
  return value;
}

export function saveAutomationPreferences(value: Omit<AutomationPreferences, "tenantId" | "updatedAt">, fetcher?: typeof fetch, signal?: AbortSignal) {
  return automationRequest<AutomationPreferences>("/api/automation/preferences", "POST", value, fetcher, signal);
}

export function startAutomationRun(kind: AutomationKind, fetcher?: typeof fetch, signal?: AbortSignal) {
  return automationRequest<AutomationRun>("/api/automation/run", "POST", { kind }, fetcher, signal);
}

export function retryAutomationRun(runId: string, fetcher?: typeof fetch, signal?: AbortSignal) {
  return automationRequest<AutomationRun>("/api/automation/retry", "POST", { runId }, fetcher, signal);
}

export function getRewardReviewDashboard(fetcher?: typeof fetch, signal?: AbortSignal) {
  return automationRequest<RewardReviewDashboard>("/api/reward-review", "GET", undefined, fetcher, signal).then(result => {
    if (!result || !result.status || !Array.isArray(result.cases) || !Array.isArray(result.drafts) || result.cases.length >= 5000 || result.drafts.length >= 200) throw new BffClientError("REWARD_REVIEW_INCOMPLETE", 503);
    return { ...result, status: parseAutomationStatus(result.status) };
  });
}

export function getRewardReviewSummary(fetcher?: typeof fetch, signal?: AbortSignal) {
  return automationRequest<RewardReviewSummary>("/api/reward-review/summary", "GET", undefined, fetcher, signal);
}

export function getRewardReviewCase(caseId: string, fetcher?: typeof fetch, signal?: AbortSignal) {
  return automationRequest<RewardReviewCase>(`/api/reward-review/cases/${encodeURIComponent(caseId)}`, "GET", undefined, fetcher, signal);
}

export function updateRewardReviewCase(caseId: string, patch: { state?: "resolved" | "dismissed"; supportResponse?: string }, fetcher?: typeof fetch, signal?: AbortSignal) {
  return automationRequest<RewardReviewCase>(`/api/reward-review/cases/${encodeURIComponent(caseId)}`, "POST", patch, fetcher, signal);
}

export function getRewardReviewDraft(draftId: string, fetcher?: typeof fetch, signal?: AbortSignal) {
  return automationRequest<RewardReviewDraft>(`/api/reward-review/drafts/${encodeURIComponent(draftId)}`, "GET", undefined, fetcher, signal);
}

export function prepareRewardReviewDraft(input: { action: "generate" | "regenerate" | "follow_up"; draftId?: string; caseIds?: string[] }, fetcher?: typeof fetch, signal?: AbortSignal) {
  return automationRequest<RewardReviewDraft>("/api/reward-review/drafts", "POST", input, fetcher, signal);
}

export function saveRewardReviewDraft(draftId: string, patch: { recipient?: string; subject?: string; body?: string }, fetcher?: typeof fetch, signal?: AbortSignal) {
  return automationRequest<RewardReviewDraft>(`/api/reward-review/drafts/${encodeURIComponent(draftId)}`, "POST", patch, fetcher, signal);
}

export function markRewardReviewDraftSent(draftId: string, fetcher?: typeof fetch, signal?: AbortSignal) {
  return automationRequest<RewardReviewDraft>(`/api/reward-review/drafts/${encodeURIComponent(draftId)}/mark-sent`, "POST", {}, fetcher, signal);
}

export function rewardReviewCsvUrl(draftId: string) {
  return `/api/reward-review/export?draftId=${encodeURIComponent(draftId)}`;
}

function supportBrainInvalid() {
  return new BffClientError("SUPPORT_BRAIN_RESULT_INVALID", 502);
}

function validateSupportBrainContext(value: unknown): SupportBrainContext {
  if (!isRecord(value) || typeof value.tenantId !== "string" || typeof value.threadId !== "string" || !Array.isArray(value.recentMessages) || !isRecord(value.durableSummary) || typeof value.updatedAt !== "string") throw supportBrainInvalid();
  if (value.recentMessages.length > 16 || value.recentMessages.some(message => !isRecord(message) || typeof message.id !== "string" || typeof message.body !== "string" || typeof message.sentAt !== "string" || typeof message.isMine !== "boolean")) throw supportBrainInvalid();
  const summary = value.durableSummary;
  if (!Array.isArray(summary.issueHistory) || !Array.isArray(summary.troubleshooting) || !Array.isArray(summary.commitments) || typeof summary.escalationStatus !== "string" || (summary.unresolvedIssue !== null && typeof summary.unresolvedIssue !== "string") || typeof summary.text !== "string") throw supportBrainInvalid();
  return value as SupportBrainContext;
}

function validateSupportBrainDraft(value: unknown): SupportBrainDraft {
  if (!isRecord(value) || value.version !== 1 || value.source !== "support-brain" || !["ready", "hold", "unavailable"].includes(String(value.state)) || !isRecord(value.context) || typeof value.intent !== "string" || typeof value.summary !== "string" || (value.draft !== null && typeof value.draft !== "string") || !["high", "medium", "low", "none"].includes(String(value.confidence)) || !isRecord(value.escalationRecommendation) || typeof value.escalationRecommendation.recommended !== "boolean" || (value.escalationRecommendation.reason !== null && typeof value.escalationRecommendation.reason !== "string") || !Array.isArray(value.missingFacts) || !isRecord(value.provenance) || !Array.isArray(value.provenance.policyVersionIds) || !Array.isArray(value.provenance.evidenceIds) || !Array.isArray(value.provenance.retrievedExampleIds) || typeof value.provenance.draftId !== "string" || !isRecord(value.decisionDetails)) throw supportBrainInvalid();
  validateSupportBrainContext(value.context);
  if (value.decision !== null) {
    if (!isRecord(value.decision) || !["ready", "review", "escalation", "no_action", "blocked"].includes(String(value.decision.route)) || typeof value.decision.intent !== "string" || (value.decision.risk !== null && typeof value.decision.risk !== "number") || !["high", "medium", "low", "none"].includes(String(value.decision.confidence)) || !Array.isArray(value.decision.deterministicRules) || typeof value.decision.policyVersion !== "string" || (value.decision.reason !== null && typeof value.decision.reason !== "string") || typeof value.decision.evaluatedAt !== "string") throw supportBrainInvalid();
  }
  return value as SupportBrainDraft;
}

export function getSupportBrainDraft(licenseId: string, page: number, threadId?: string, fetcher?: typeof fetch, signal?: AbortSignal) {
  const suffix = threadId ? `&threadId=${encodeURIComponent(threadId)}` : "";
  const path = `/api/licenses/messaging/support-brain/draft?licenseId=${encodeURIComponent(licenseId)}&page=${page}${suffix}`;
  return readEnvelope<SupportBrainDraft>(path, fetcher, signal).then(envelope => validateMessageAssistEnvelope(envelope, validateSupportBrainDraft));
}

export function getSupportBrainContext(threadId: string, fetcher?: typeof fetch, signal?: AbortSignal) {
  const path = `/api/licenses/messaging/support-brain/context?threadId=${encodeURIComponent(threadId)}`;
  return readEnvelope<SupportBrainContext>(path, fetcher, signal).then(envelope => validateMessageAssistEnvelope(envelope, validateSupportBrainContext));
}

export function submitSupportBrainFeedback(draftId: string, decision: SupportBrainFeedback["decision"], finalReply: string | null, signal?: AbortSignal, fetcher?: typeof fetch) {
  return messagingCommand<SupportBrainFeedback>("/api/licenses/messaging/support-brain/feedback", { draftId, decision, finalReply }, result => {
    if (!isRecord(result) || !isRecord(result.data) || result.data.version !== 1 || typeof result.data.draftId !== "string" || result.data.draftId !== draftId || !["approved", "rejected"].includes(String(result.data.state)) || !["approved_unchanged", "approved_edited", "rejected"].includes(String(result.data.decision)) || typeof result.data.eligibleForRetrieval !== "boolean" || (result.data.exampleId !== null && typeof result.data.exampleId !== "string")) throw supportBrainInvalid();
    return result.data as SupportBrainFeedback;
  }, signal, fetcher);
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

/**
 * A sanitized group reference attached to a fleet-performance row.  The
 * provider may omit the group column entirely, so `null` means unavailable
 * while an empty array means the provider reported no groups.
 */
export type LicensePerformanceGroup = {
  id: string | null;
  name: string | null;
  licenseCount: number | null;
};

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
    // Inventory rows may be complete while an optional summary/group/credit
    // companion is unavailable. This marker keeps that distinction explicit for
    // consumers that inspect coverage rather than the outer envelope state.
    metadataComplete?: boolean;
    // A durable membership seed contains every owned ID while the detailed
    // `licenses.list` projection is still being built behind it.
    detailsComplete?: boolean;
  }
  | { state: "building"; indexedCount: number; providerTotal: number | null; indexedAt: null; metadataComplete?: boolean; detailsComplete?: boolean };
export type LicenseDirectoryStatus = "all" | "reporting" | "leased" | "bound" | "flagged" | "transit";
export type LicenseDirectoryFilters = { status?: LicenseDirectoryStatus; attestedOnly?: boolean; onlineOnly?: boolean; inTransitOnly?: boolean };
export type LicenseDirectoryCounts = Record<"all" | "reporting" | "leased" | "bound" | "flagged" | "transit", number | null>;
export type LicenseDirectorySearch = { source: "synthetic-fixture" | "upstream"; query: string; licenses: LicenseRecord[]; pagination: PageInfo; counts: LicenseDirectoryCounts; coverage: LicenseDirectoryCoverage; fetchedAt: string };
export type LicenseDirectoryGroups = { source: "synthetic-fixture" | "upstream"; query: string; groups: LicenseGroup[]; coverage: LicenseDirectoryCoverage; fetchedAt: string };

// The complete-account snapshot, in one response rather than one bounded page.
// The catalog it carries is the part of the Licenses table that barely moves, so
// the browser keeps it and re-reads only when the operator asks for a rebuild.
export const LICENSE_INVENTORY_ROUTE = "/api/licenses/inventory";
export type LicenseIndexProgress = {
  phase: "indexing" | "ready";
  indexedCount: number;
  providerTotal: number | null;
  indexedAt: string | null;
  detailsComplete: boolean;
  pollAfterMs: number | null;
  fetchedAt: string;
};

export async function getLicenseIndexProgress(fetcher?: typeof fetch, signal?: AbortSignal) {
  const envelope = await readEnvelope<LicenseIndexProgress>("/api/licenses/index", fetcher, signal);
  const data = envelope.data;
  if (data && (
    !["indexing", "ready"].includes(data.phase)
    || !Number.isSafeInteger(data.indexedCount) || data.indexedCount < 0
    || (data.providerTotal !== null && (!Number.isSafeInteger(data.providerTotal) || data.providerTotal < data.indexedCount))
    || typeof data.detailsComplete !== "boolean"
    || (data.indexedAt !== null && (typeof data.indexedAt !== "string" || !Number.isFinite(Date.parse(data.indexedAt))))
    || typeof data.fetchedAt !== "string" || !Number.isFinite(Date.parse(data.fetchedAt))
    || (data.phase === "ready" && (!data.detailsComplete || data.pollAfterMs !== null || data.indexedAt === null || (data.providerTotal !== null && data.indexedCount !== data.providerTotal)))
    || (data.phase === "indexing" && (!Number.isSafeInteger(data.pollAfterMs) || data.pollAfterMs! < 250 || data.pollAfterMs! > 5000))
  )) throw new BffClientError("BFF_ENVELOPE_INVALID", 502);
  return envelope;
}

export type LicenseInventoryCoverage = LicenseDirectoryCoverage;

export type LicenseInventorySnapshot = {
  source: "synthetic-fixture" | "upstream";
  /** `prefix` is the first chunk. `unchanged` repeats no rows when `since` matches. */
  delivery?: "full" | "prefix" | "unchanged";
  licenses: LicenseRecord[];
  summary: LicensesOverview["summary"];
  groups: LicenseGroup[];
  // Present when the row-complete snapshot could not refresh its optional group
  // companion. The envelope source list carries the same failure for the UI;
  // keeping the code in the data makes the snapshot self-describing to callers
  // that consume it without that envelope.
  groupsError?: string | null;
  activationCredits: number | null;
  providerTotal: number | null;
  // Null while a resumable build is still running and no complete index exists.
  indexedAt: string | null;
  coverage: LicenseInventoryCoverage;
  counts: LicenseDirectoryCounts;
  fetchedAt: string;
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
  leasePreferencesWritable?: boolean;
};

export type AccountLeaseSettings = {
  licenseLeaseDefaultSharePercentage: number;
  licenseLeaseDefaultDurationMonths: number;
  licenseLeaseDefaultMinUptimePercentage: number;
  licenseMarketplaceOn: boolean;
};
export type AccountSettingsResult = { state: "verified"; wallet: AccountLeaseSettings; checkedAt: string } | { state: "unconfirmed" };

export async function saveAccountSettings(expected: AccountLeaseSettings, proposed: AccountLeaseSettings, signal?: AbortSignal) {
  const result = await automationRequest<AccountSettingsResult>("/api/account/settings", "POST", { expected, proposed }, undefined, signal);
  if (result?.state === "unconfirmed") return result;
  if (result?.state !== "verified" || !result.wallet || typeof result.checkedAt !== "string" || !Number.isFinite(Date.parse(result.checkedAt)) || Object.keys(proposed).some(key => result.wallet[key as keyof AccountLeaseSettings] !== proposed[key as keyof AccountLeaseSettings])) throw new BffClientError("ACCOUNT_SETTINGS_RESULT_INVALID", 502);
  return result;
}

export type StatisticsOverview = {
  /** Provider observation time for the returned statistics snapshot. */
  fetchedAt?: string;
  /** Optional group metadata may be unavailable while numeric metrics remain usable. */
  licensePerformanceGroupsError?: string;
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
  licenseDaily: Array<{ date: string; uptime: number | null; sumMicros: number; allocationCount: number; buckets: string[] }>;
  daily?: Array<{ date: string; amountMicros: string; allocationCount?: number | null }>;
  licensePerformance: Array<{
    licenseId?: string;
    nodeId?: string;
    alias?: string | null;
    groups?: LicensePerformanceGroup[] | null;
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
  /** Provider observation time for the returned account summary. */
  fetchedAt?: string;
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
  /** Opaque owner/recipient/lease/thread binding for the visible composer. */
  draftScope?: string | null;
  latestMessageId?: string | null;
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

// The two audiences the operator chooses between. Each is resolved by the
// server from the signed-in account's licenses; the browser only names the rule
// and reads back the server's own counts and recipient sample.
export type LicenseBroadcastAudienceId = "all_eligible_ulos" | "bound_communications_enabled";

// The labels live beside the client so the panel, the request, and the backend
// enum cannot drift into three different spellings.
export const LICENSE_BROADCAST_AUDIENCES: ReadonlyArray<{ id: LicenseBroadcastAudienceId; label: string; description: string; scope: string }> = [
  { id: "all_eligible_ulos", label: "Every eligible ULO", description: "One message per operator, even when several of your licenses are leased to the same ULO.", scope: "Deduped by operator" },
  { id: "bound_communications_enabled", label: "Bound licenses with messaging", description: "One message per bound, leased license whose operator has messaging enabled.", scope: "One recipient per license" },
];

export const isLicenseBroadcastAudience = (value: unknown): value is LicenseBroadcastAudienceId => LICENSE_BROADCAST_AUDIENCES.some(entry => entry.id === value);

export type LicenseBroadcastAudience = {
  id: LicenseBroadcastAudienceId;
  boundLeasedLicenses: number;
  checkedLicenses: number;
  eligibleLicenses: number;
  eligibleUlos: number;
  eligibleUloCountComplete: boolean;
  excludedLicenses: number;
  unresolvedLicenses: number;
  truncated: boolean;
  maxRecipients: number;
};

export type LicenseBroadcastCoverageState = "complete" | "partial";

export type LicenseBroadcastCoverage = {
  state: LicenseBroadcastCoverageState;
  reason?: string;
  checkedLicenses: number;
  truncated: boolean;
  maxRecipients: number;
};

export type LicenseBroadcastCounts = { totalLicenses: number; eligible: number; excluded: number };
export type LicenseBroadcastExclusion = { reason: string; count: number };
export type LicenseBroadcastRecipient = { licenseId: string; alias: string | null };
export type LicenseBroadcastExcludedLicense = LicenseBroadcastRecipient & { reason: string };

export type LicenseBroadcastAudienceData = {
  resolutionId?: string;
  nextCursor?: string | null;
  source: "upstream" | "synthetic-fixture";
  optedIn: true;
  audience: LicenseBroadcastAudience;
  recipients: LicenseBroadcastRecipient[];
  excluded: LicenseBroadcastExcludedLicense[];
  coverage: LicenseBroadcastCoverage;
  counts: LicenseBroadcastCounts;
  exclusions: LicenseBroadcastExclusion[];
  sample: LicenseBroadcastRecipient[];
  fetchedAt: string;
};

export type LicenseBroadcastPreview = {
  state: "preview";
  audience: LicenseBroadcastAudience;
  recipients: LicenseBroadcastRecipient[];
  recipientCount: number;
  coverage: LicenseBroadcastCoverage;
  counts: LicenseBroadcastCounts;
  exclusions: LicenseBroadcastExclusion[];
  confirmationId: string;
  messageLength: number;
  expiresAt: string;
  confirmationRequired: true;
  readbackRequired: true;
  liveAccepted: boolean;
};

// `confirm` is fail-closed: it refuses with LIVE_BROADCAST_NOT_ACCEPTED until a
// provider mass-send contract is accepted, so no verified payload has been
// observed yet. This is the minimum the review surface needs when one lands.
export type LicenseBroadcastResult = {
  state: "verified" | "unconfirmed";
  recipientCount: number;
  acceptedCount?: number;
  failedCount?: number;
  broadcastId?: string;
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
    MESSAGING_INPUT_CHANGED: "This conversation changed after review. Refresh it and review your reply again before sending.",
    MESSAGING_INPUT_ALREADY_CLAIMED: "This conversation already has a send attempt. Refresh it to verify that attempt; do not send the same reply again.",
    MESSAGING_CONFIRMATION_CHANGED: "Another request is checking this send. Refresh the conversation to verify its result; do not resend.",
    MESSAGING_STORAGE_UNAVAILABLE: "NodeHub cannot safely confirm delivery right now. Refresh the conversation and check the last send before replying again.",
    MESSAGING_CONVERSATION_REQUIRED: "Open an existing conversation before reviewing a reply to send.",
    MESSAGING_PARTICIPANT_MISMATCH: "The provider records disagree about this conversation's recipient. Refresh and verify the selected operator before replying.",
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
    LIVE_BROADCAST_NOT_ACCEPTED: "NodeHub resolved the audience and bound this exact text, but no provider command can address a whole audience yet, so nothing was sent. Message operators one at a time from their conversation.",
    MESSAGING_BROADCAST_EMPTY_AUDIENCE: "No license qualifies for this broadcast audience right now, so there is nothing to send.",
    MESSAGING_BROADCAST_PARTIAL_AUDIENCE: "NodeHub could not check every license for this audience, so it will not prepare a broadcast. Refresh and try again.",
    MESSAGING_BROADCAST_CAPACITY: "Too many broadcast reviews are open for this account. Wait a moment, then start a fresh review.",
    MESSAGING_BROADCAST_RATE_LIMITED: "Too many broadcast requests. Wait a minute before trying again.",
    MESSAGING_BROADCAST_AUDIENCE_CHANGED: "Your license inventory changed while checking this audience. Refresh the audience to review the current set.",
    MESSAGING_BROADCAST_RESOLUTION_EXPIRED: "This audience check expired. Refresh the audience before reviewing the message.",
    MESSAGING_BROADCAST_RESOLUTION_BUSY: "Another request is completing this audience check. Wait for it to finish, then refresh the audience.",
    MESSAGING_BROADCAST_RESOLUTION_CAPACITY: "Several audience checks are already saved for this session. Wait for older checks to expire before refreshing again.",
    MESSAGING_BROADCAST_AUDIENCE_CAPACITY: "This account exceeds the supported audience-check limit. Contact your NodeHub administrator; no partial audience will be reviewed.",
    OWNER_BETA_PAUSED: "Beta draft preparation is paused. Existing saved drafts remain available; resume testing deliberately before preparing new replies.",
    MESSAGING_BROADCAST_CONFIRMATION_INVALID: "This broadcast review expired or was already used. Build a fresh review before continuing.",
    MESSAGING_BROADCAST_AUDIENCE_INVALID: "NodeHub could not verify this broadcast audience, so nothing was sent. Refresh the audience and choose it again.",
    MESSAGING_BROADCAST_QUERY_INVALID: "NodeHub rejected the broadcast selection request. Nothing was sent.",
    MESSAGING_BROADCAST_REQUEST_INVALID: "NodeHub rejected this broadcast request. Refresh the resolved audience and try again.",
    MESSAGING_BROADCAST_SOURCE_INVALID: "NodeHub could not read the license inventory behind this audience. Nothing was sent.",
    MESSAGING_BROADCAST_REQUEST_FAILED: "NodeHub could not resolve this account’s broadcast audience. Retry audience resolution; nothing has been sent.",
    BFF_READ_TIMEOUT: "Audience resolution took too long. Retry audience resolution; nothing has been sent.",
    BFF_READ_FAILED: "The account read could not be completed. Retry; nothing has been sent.",
    BFF_ACCESS_BLOCKED: "The deployment’s access gate blocked this account read. Retrying cannot resolve an access denial; contact your NodeHub administrator. Nothing has been sent.",
    MESSAGING_BROADCAST_RESULT_INVALID: "NodeHub could not verify the broadcast result. Check the account message history before retrying.",
    APP_ROUTE_NOT_FOUND: "Broadcasting is not available on this NodeHub deployment yet. Nothing was sent.",
    UPSTREAM_SUBJECT_MISMATCH: "Unetwork returned messaging eligibility for a different account. NodeHub stopped this request; nothing was sent.",
    DEMO_SESSION_REQUIRED: "This demo session cannot read a broadcast audience. Sign in to the demo account again.",
    SIGN_IN_REQUIRED: "Your session ended. Sign in again to continue.",
    SUPPORT_RUN_STALE_INPUT: "The conversation changed. Refresh it and review a new reply before copying or sending.",
    SUPPORT_RUN_BINDING_INVALID: "NodeHub could not verify this reply's conversation. Refresh and review the conversation again.",
    SUPPORT_RUN_NOT_FOUND: "This reply review is unavailable. Refresh the conversation and prepare a new review.",
    SUPPORT_RUN_FEEDBACK_INVALID: "NodeHub could not approve this reply. Review the text and try again.",
      SUPPORT_RUN_COPY_INVALID: "This reply has no current approval for copying. Refresh and review it again.",
      SUPPORT_RUN_CONVERSATION_RESTRICTED: "This conversation no longer permits a reply. Refresh its permissions and review it manually before continuing.",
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
      if (response.status === 403) throw new BffClientError("BFF_ACCESS_BLOCKED", 403);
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

async function messagingCommand<T>(path: string, body: object, validate: (result: any) => T, signal?: AbortSignal, fetcher: typeof fetch = fetch, timeoutMs = 45000, timeoutCode?: string): Promise<T> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel();
  else signal?.addEventListener("abort", cancel, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; cancel(); }, timeoutMs);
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
    if (timedOut && timeoutCode) throw new LicenseMessagingError(timeoutCode, 504);
    if (error instanceof LicenseMessagingError) throw error;
    throw new LicenseMessagingError("MESSAGING_REQUEST_FAILED", 503);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}

const safeMessagingId = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const safeMessagingTime = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value));

export function previewLicenseMessage(licenseId: string, page: number, body: string, signal?: AbortSignal, fetcher?: typeof fetch, supportRunId?: string) {
  return messagingCommand<LicenseMessagePreview>("/api/licenses/messaging/send/preview", { licenseId, page, body, ...(supportRunId ? { supportRunId } : {}) }, result => {
    if (result.state !== "preview" || !safeMessagingId(result.licenseId) || result.licenseId !== licenseId || typeof result.alias !== "string" && result.alias !== null || !Number.isSafeInteger(result.messageLength) || result.messageLength < 1 || result.messageLength > 5000 || typeof result.confirmationId !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(result.confirmationId) || !safeMessagingTime(result.expiresAt) || result.confirmationRequired !== true || result.readbackRequired !== true || typeof result.liveAccepted !== "boolean") throw new LicenseMessagingError("MESSAGING_RESULT_INVALID", 502);
    if (result.draftScope !== undefined && result.draftScope !== null && (typeof result.draftScope !== "string" || !/^threadref-[0-9a-f]{40}$/.test(result.draftScope)) || result.latestMessageId !== undefined && result.latestMessageId !== null && !safeMessagingId(result.latestMessageId)) throw new LicenseMessagingError("MESSAGING_RESULT_INVALID", 502);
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

const SUPPORT_RUNS_ROUTE = "/api/licenses/messaging/support-brain/runs";
// Support creation includes serial ownership/provider reads before and after
// the 30-second model pipeline. Keep send/feedback timers separate. Uncertain
// support requests retain their key so even a lost response cannot buy a rerun.
export const SUPPORT_RUN_TIMEOUT_MS = 240000;
function validateSupportRun(value: unknown): SupportRun {
  if (!isRecord(value) || !safeMessagingId(value.runId) || !safeMessagingId(value.conversationRef)
    || !safeMessagingId(value.licenseId) || typeof value.scopeId !== "string"
    || !["generated", "unavailable", "no_reply"].includes(String(value.availability))
    || !["manual_send", "copy_only", "prohibited"].includes(String(value.deliveryPermission))
    || !Array.isArray(value.reviewReasons) || value.reviewReasons.some(reason => typeof reason !== "string")
    || !(value.customerDraft === null || validMessageAssistString(value.customerDraft))
    || value.availability === "generated" && !validMessageAssistString(value.customerDraft)
    || value.availability !== "generated" && value.customerDraft !== null
    || !validMessageAssistString(value.summary, 12000) || !Array.isArray(value.unansweredMessageIds)
      || value.unansweredMessageIds.length > 100 || value.unansweredMessageIds.some(id => !safeMessagingId(id))
      || value.historyWindow !== undefined && !validSupportWindow(value.historyWindow)
      || value.dataView !== undefined && value.dataView !== null && !validSupportData(value.dataView)
      || isRecord(value.dataView) && (!validSupportWindow(value.historyWindow) || !validSupportWindow(value.dataView.conversationWindow)
        || value.dataView.conversationWindow.startAt !== value.historyWindow.startAt || value.dataView.conversationWindow.endAt !== value.historyWindow.endAt)
    || !(value.latestMessageId === null || safeMessagingId(value.latestMessageId))
    || typeof value.historyPartial !== "boolean" || !safeMessagingTime(value.createdAt) || !safeMessagingTime(value.updatedAt)
    || !(value.reason === null || typeof value.reason === "string" && value.reason.length <= 600)
    || value.reviewReasons.length > 16 || value.reviewReasons.some(reason => typeof reason !== "string" || reason.length > 96)
    || ![value.approvedAt, value.copiedAt, value.verifiedSentAt].every(stamp => stamp === null || safeMessagingTime(stamp))) {
    throw new LicenseMessagingError("SUPPORT_RUN_RESULT_INVALID", 502);
  }
  return value as SupportRun;
}

export function createSupportRun(input: { licenseId: string; conversationId: string; idempotencyKey: string; expectedLatestMessageId?: string; guidance?: string; parentRunId?: string }, signal?: AbortSignal, fetcher?: typeof fetch) {
  return messagingCommand<SupportRun>(SUPPORT_RUNS_ROUTE, input, result => {
    const run = validateSupportRun(result.data);
    if (run.licenseId !== input.licenseId || input.conversationId.startsWith("threadref-") && run.conversationRef !== input.conversationId || input.expectedLatestMessageId && run.latestMessageId !== input.expectedLatestMessageId) throw new LicenseMessagingError("SUPPORT_RUN_RESULT_INVALID", 502);
    return run;
  }, signal, fetcher, SUPPORT_RUN_TIMEOUT_MS, "SUPPORT_RUN_TIMEOUT");
}

export function getSupportRun(runId: string, fetcher?: typeof fetch, signal?: AbortSignal) {
  if (!safeMessagingId(runId)) return Promise.reject(new LicenseMessagingError("SUPPORT_RUN_ID_INVALID", 400));
  return readEnvelope<SupportRun>(`${SUPPORT_RUNS_ROUTE}/${encodeURIComponent(runId)}`, fetcher, signal).then(result => validateSupportRun(result.data));
}

export function submitSupportRunFeedback(runId: string, decision: "approved_unchanged" | "approved_edited" | "rejected", finalReply: string | null, signal?: AbortSignal, fetcher?: typeof fetch) {
  return messagingCommand<SupportRun>(`${SUPPORT_RUNS_ROUTE}/${encodeURIComponent(runId)}/feedback`, { decision, finalReply }, result => validateSupportRun(result.data), signal, fetcher);
}

export function recordSupportRunCopy(runId: string, signal?: AbortSignal, fetcher?: typeof fetch) {
  return messagingCommand<SupportRun>(`${SUPPORT_RUNS_ROUTE}/${encodeURIComponent(runId)}/copied`, {}, result => validateSupportRun(result.data), signal, fetcher);
}

/** Called only by the composer's explicit Send action. Generation never reviews
 * or sends. Capture the edited text once, retain server preview/confirmation
 * binding, and never retry a potentially dispatched confirmation. */
export async function sendReviewedLicenseMessage(input: { licenseId: string; page: number; body: string; expectedDraftScope: string | null; expectedLatestMessageId: string | null; supportRun?: SupportRun | null; requireApproved?: boolean }, options: { signal?: AbortSignal; fetcher?: typeof fetch; onDispatch?: () => void } = {}) {
  const { licenseId, page, supportRun, expectedDraftScope, expectedLatestMessageId } = input;
  const body = input.body.trim();
  const { signal, fetcher, onDispatch } = options;
  signal?.throwIfAborted();
  if (!expectedDraftScope) throw new LicenseMessagingError("MESSAGING_TARGET_CHANGED", 409);
  if (supportRun?.availability === "generated") {
    if (supportRun.licenseId !== licenseId || supportRun.deliveryPermission !== "manual_send") throw new LicenseMessagingError("SUPPORT_RUN_DELIVERY_INVALID", 409);
    if (input.requireApproved) {
      if (!supportRun.approvedAt || supportRun.finalReply !== body || supportRun.decision === "rejected") throw new LicenseMessagingError("SUPPORT_RUN_REVIEW_REQUIRED", 409);
    } else await submitSupportRunFeedback(supportRun.runId, body === supportRun.customerDraft?.trim() ? "approved_unchanged" : "approved_edited", body, signal, fetcher);
    signal?.throwIfAborted();
  }
  const preview = await previewLicenseMessage(licenseId, page, body, signal, fetcher, supportRun?.availability === "generated" ? supportRun.runId : undefined);
  signal?.throwIfAborted();
  if (!preview.liveAccepted) return preview;
  if (preview.messageLength !== body.length) throw new LicenseMessagingError("MESSAGING_RESULT_INVALID", 502);
  // The former review screen displayed the freshly resolved recipient. With
  // one Send click, any change from the visible composer must stop instead.
  if (preview.draftScope !== expectedDraftScope) throw new LicenseMessagingError("MESSAGING_TARGET_CHANGED", 409);
  if (preview.latestMessageId !== expectedLatestMessageId) throw new LicenseMessagingError("MESSAGING_INPUT_CHANGED", 409);
  onDispatch?.();
  return confirmLicenseMessage(preview.confirmationId, licenseId, signal, fetcher);
}

// One audience read asks the provider about every bound lease, so it is given a
// larger budget than an ordinary page read while staying inside the BFF ceiling.
const BROADCAST_READ_TIMEOUT_MS = 60000;
const BROADCAST_SAFE_REASON = /^[A-Z0-9_]{1,80}$/;
// Coverage reasons are lower-case snake (`audience_truncated`), unlike the
// upper-case exclusion codes the same payload carries.
const BROADCAST_COVERAGE_REASON = /^[a-z0-9_]{1,80}$/;

function safeBroadcastCount(value: unknown) {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : null;
}

function broadcastInvalid() {
  return new BffClientError("MESSAGING_BROADCAST_AUDIENCE_INVALID", 502);
}

function validateLicenseBroadcastRecipient(value: unknown): LicenseBroadcastRecipient {
  if (!isRecord(value) || !safeMessagingId(value.licenseId) || !(value.alias === null || validMessageAssistString(value.alias, 120))) throw broadcastInvalid();
  return value as LicenseBroadcastRecipient;
}

function validateLicenseBroadcastRecipients(value: unknown, expected: number | null = null): LicenseBroadcastRecipient[] {
  if (!Array.isArray(value)) throw broadcastInvalid();
  for (const entry of value) validateLicenseBroadcastRecipient(entry);
  if (expected !== null && value.length !== expected) throw broadcastInvalid();
  return value as LicenseBroadcastRecipient[];
}

function validateLicenseBroadcastExclusions(value: unknown, excludedTotal: number): LicenseBroadcastExclusion[] {
  if (!Array.isArray(value) || value.length > 24) throw broadcastInvalid();
  let sum = 0;
  for (const entry of value) {
    if (!isRecord(entry) || !BROADCAST_SAFE_REASON.test(String(entry.reason)) || safeBroadcastCount(entry.count) === null) throw broadcastInvalid();
    sum += entry.count as number;
  }
  if (sum !== excludedTotal) throw broadcastInvalid();
  return value as LicenseBroadcastExclusion[];
}

// The audience block is the server's own accounting, so every field has to
// reconcile: selected plus excluded plus unresolved must equal what it checked,
// and it can never check more licenses than the account holds.
function validateLicenseBroadcastAudience(value: unknown, audience: LicenseBroadcastAudienceId): LicenseBroadcastAudience {
  if (!isRecord(value) || value.id !== audience) throw broadcastInvalid();
  const bound = safeBroadcastCount(value.boundLeasedLicenses);
  const checked = safeBroadcastCount(value.checkedLicenses);
  const eligible = safeBroadcastCount(value.eligibleLicenses);
  const ulos = safeBroadcastCount(value.eligibleUlos);
  const excluded = safeBroadcastCount(value.excludedLicenses);
  const unresolved = safeBroadcastCount(value.unresolvedLicenses);
  const maxRecipients = safeBroadcastCount(value.maxRecipients);
  if (bound === null || checked === null || eligible === null || ulos === null || excluded === null || unresolved === null || maxRecipients === null || maxRecipients < 1 || checked > bound || ulos > eligible || eligible + excluded + unresolved !== checked || typeof value.eligibleUloCountComplete !== "boolean" || typeof value.truncated !== "boolean") throw broadcastInvalid();
  return value as LicenseBroadcastAudience;
}

function validateLicenseBroadcastCoverage(value: unknown, audienceBlock: LicenseBroadcastAudience): LicenseBroadcastCoverage {
  if (!isRecord(value) || (value.state !== "complete" && value.state !== "partial")) throw broadcastInvalid();
  if (safeBroadcastCount(value.checkedLicenses) !== audienceBlock.checkedLicenses || typeof value.truncated !== "boolean" || value.truncated !== audienceBlock.truncated || safeBroadcastCount(value.maxRecipients) !== audienceBlock.maxRecipients) throw broadcastInvalid();
  if (value.reason !== undefined && !BROADCAST_COVERAGE_REASON.test(String(value.reason))) throw broadcastInvalid();
  // A truncated or unresolved read is partial by definition; showing it as
  // complete would offer a review over a narrower audience than described.
  if ((audienceBlock.truncated || audienceBlock.unresolvedLicenses > 0) !== (value.state === "partial")) throw broadcastInvalid();
  return value as LicenseBroadcastCoverage;
}

// Returns the counts plus the authoritative "not selected" total. Licenses
// beyond `maxRecipients` were never examined, so they are absent from
// `excludedLicenses`/`unresolvedLicenses`; `counts.excluded` and the exclusions
// table both carry them, and the totals identity is what proves it.
function validateLicenseBroadcastCounts(value: unknown, audienceBlock: LicenseBroadcastAudience, selected: number): { counts: LicenseBroadcastCounts; unselected: number } {
  if (!isRecord(value)) throw broadcastInvalid();
  const total = safeBroadcastCount(value.totalLicenses);
  const eligible = safeBroadcastCount(value.eligible);
  const excluded = safeBroadcastCount(value.excluded);
  if (total === null || eligible === null || excluded === null) throw broadcastInvalid();
  const truncatedCount = audienceBlock.truncated ? audienceBlock.boundLeasedLicenses - audienceBlock.checkedLicenses : 0;
  if (truncatedCount < 0) throw broadcastInvalid();
  const examinedNonRecipients = audienceBlock.excludedLicenses + audienceBlock.unresolvedLicenses;
  if (total !== audienceBlock.boundLeasedLicenses || eligible !== audienceBlock.eligibleLicenses || eligible !== selected) throw broadcastInvalid();
  const unselected = total - eligible;
  // `counts.excluded` is every candidate the audience does not address, so it
  // carries the licenses beyond `maxRecipients` that were never examined as well
  // as the examined non-recipients; `audience.excludedLicenses` stays the
  // narrower count of checked licenses that were classified out.
  if (unselected !== examinedNonRecipients + truncatedCount || excluded !== unselected) throw broadcastInvalid();
  return { counts: value as LicenseBroadcastCounts, unselected };
}

export async function getLicenseBroadcastAudience(audience: LicenseBroadcastAudienceId, fetcher?: typeof fetch, signal?: AbortSignal) {
  if (!isLicenseBroadcastAudience(audience)) return Promise.reject(new BffClientError("MESSAGING_BROADCAST_AUDIENCE_INVALID", 400));
  const deadline = Date.now() + 20 * 60000;
  let cursor: string | null = null, resolutionId: string | undefined, previousChecked = -1, total: number | undefined;
  for (let page = 0; page < 401; page++) {
    if (signal?.aborted) throw new BffClientError("BFF_READ_ABORTED", 499);
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new BffClientError("MESSAGING_BROADCAST_RESOLUTION_EXPIRED", 408);
    const path: string = `/api/licenses/messaging/broadcast/audience?audience=${audience}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const result: ReadEnvelope<LicenseBroadcastAudienceData> = await readEnvelope<LicenseBroadcastAudienceData>(path, fetcher, signal, Math.min(remaining, BROADCAST_READ_TIMEOUT_MS)).then(envelope => validateMessageAssistEnvelope(envelope, value => {
    if (!isRecord(value) || !MESSAGE_ASSIST_SOURCES.has(value.source as LicenseBroadcastAudienceData["source"]) || value.optedIn !== true) throw broadcastInvalid();
    const audienceBlock = validateLicenseBroadcastAudience(value.audience, audience);
    const recipients = validateLicenseBroadcastRecipients(value.recipients, audienceBlock.eligibleLicenses);
    if (recipients.length > audienceBlock.checkedLicenses) throw broadcastInvalid();
    const excluded = validateLicenseBroadcastRecipients(value.excluded, audienceBlock.excludedLicenses);
    for (const entry of excluded) if (!BROADCAST_SAFE_REASON.test(String((entry as { reason?: unknown }).reason))) throw broadcastInvalid();
    const { unselected } = validateLicenseBroadcastCounts(value.counts, audienceBlock, recipients.length);
    validateLicenseBroadcastCoverage(value.coverage, audienceBlock);
    validateLicenseBroadcastExclusions(value.exclusions, unselected);
    const sample = validateLicenseBroadcastRecipients(value.sample);
    if (sample.length > 5 || sample.length > recipients.length) throw broadcastInvalid();
    if (!safeMessagingTime(value.fetchedAt)) throw broadcastInvalid();
    if (value.resolutionId !== undefined) {
      if (typeof value.resolutionId !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value.resolutionId)) throw broadcastInvalid();
      if (value.nextCursor !== null && (typeof value.nextCursor !== "string" || value.nextCursor !== `${value.resolutionId}:${audienceBlock.checkedLicenses}` || !audienceBlock.truncated)) throw broadcastInvalid();
      if (value.nextCursor === null && audienceBlock.truncated) throw broadcastInvalid();
    } else if (value.nextCursor !== undefined) throw broadcastInvalid();
    return value as LicenseBroadcastAudienceData;
    }));
    const data: LicenseBroadcastAudienceData | null = result.data;
    if (signal?.aborted) throw new BffClientError("BFF_READ_ABORTED", 499);
    if (!data || data.resolutionId === undefined) {
      if (resolutionId !== undefined) throw broadcastInvalid();
      return result;
    }
    if (resolutionId !== undefined && (resolutionId !== data.resolutionId || total !== data.counts.totalLicenses)) throw broadcastInvalid();
    if (data.audience.checkedLicenses <= previousChecked) throw broadcastInvalid();
    resolutionId = data.resolutionId; total = data.counts.totalLicenses; previousChecked = data.audience.checkedLicenses;
    if (data.nextCursor === null) return result;
    cursor = data.nextCursor ?? null;
  }
  throw new BffClientError("MESSAGING_BROADCAST_AUDIENCE_CAPACITY", 422);
}

function validateLicenseBroadcastPreview(value: unknown, audience: LicenseBroadcastAudienceId, body: string): LicenseBroadcastPreview {
  const invalid = () => new LicenseMessagingError("MESSAGING_BROADCAST_AUDIENCE_INVALID", 502);
  try {
    if (!isRecord(value) || value.state !== "preview" || typeof value.confirmationId !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value.confirmationId) || !safeMessagingTime(value.expiresAt) || value.confirmationRequired !== true || value.readbackRequired !== true || typeof value.liveAccepted !== "boolean") throw invalid();
    const audienceBlock = validateLicenseBroadcastAudience(value.audience, audience);
    const recipients = validateLicenseBroadcastRecipients(value.recipients, audienceBlock.eligibleLicenses);
    const { unselected } = validateLicenseBroadcastCounts(value.counts, audienceBlock, recipients.length);
    const coverage = validateLicenseBroadcastCoverage(value.coverage, audienceBlock);
    validateLicenseBroadcastExclusions(value.exclusions, unselected);
    const recipientCount = safeBroadcastCount(value.recipientCount);
    // The server refuses a partial or empty audience before it binds a review,
    // so a preview that arrives partial is a contract violation, not a soft state.
    if (coverage.state !== "complete" || recipientCount === null || recipientCount < 1 || recipientCount !== recipients.length) throw invalid();
    const messageLength = safeBroadcastCount(value.messageLength);
    if (messageLength === null || messageLength < 1 || messageLength > 5000 || messageLength !== body.length) throw invalid();
    return value as LicenseBroadcastPreview;
  } catch (error) {
    // The shared audience helpers raise the read-side error type; a command
    // payload that fails them is still a failed broadcast review.
    if (error instanceof LicenseMessagingError) throw error;
    throw invalid();
  }
}

export function previewLicenseBroadcast(audience: LicenseBroadcastAudienceId, body: string, signal?: AbortSignal, fetcher?: typeof fetch, resolutionId?: string) {
  if (!isLicenseBroadcastAudience(audience)) return Promise.reject(new LicenseMessagingError("MESSAGING_BROADCAST_AUDIENCE_INVALID", 400));
  return messagingCommand<LicenseBroadcastPreview>("/api/licenses/messaging/broadcast/preview", { audience, body, ...(resolutionId ? { resolutionId } : {}) }, result => validateLicenseBroadcastPreview(result, audience, body), signal, fetcher);
}

export function confirmLicenseBroadcast(confirmationId: string, signal?: AbortSignal, fetcher?: typeof fetch) {
  return messagingCommand<LicenseBroadcastResult>("/api/licenses/messaging/broadcast/confirm", { confirmationId }, result => {
    if ((result.state !== "verified" && result.state !== "unconfirmed") || safeBroadcastCount(result.recipientCount) === null || result.recipientCount < 1) throw new LicenseMessagingError("MESSAGING_BROADCAST_RESULT_INVALID", 502);
    if (result.state === "verified" && (safeBroadcastCount(result.acceptedCount) === null || safeBroadcastCount(result.failedCount) === null || result.acceptedCount + result.failedCount !== result.recipientCount || !safeMessagingTime(result.checkedAt) || (result.broadcastId !== undefined && !safeMessagingId(result.broadcastId)))) throw new LicenseMessagingError("MESSAGING_BROADCAST_RESULT_INVALID", 502);
    if (result.state === "unconfirmed" && result.checkedAt !== undefined) throw new LicenseMessagingError("MESSAGING_BROADCAST_RESULT_INVALID", 502);
    return result as LicenseBroadcastResult;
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

// `refresh` is the operator's explicit "rebuild the catalog" action. Every other
// caller reads the snapshot the server already has, so a Dashboard Refresh stays
// limited to the live overlay.
function validateLicenseInventorySnapshot(value: unknown): LicenseInventorySnapshot {
  const invalid = () => new BffClientError("BFF_ENVELOPE_INVALID", 502);
  if (!isRecord(value) || !Array.isArray(value.licenses) || !Array.isArray(value.groups) || (value.source !== "upstream" && value.source !== "synthetic-fixture") || (value.summary !== null && !isRecord(value.summary)) || (value.groupsError !== undefined && value.groupsError !== null && (typeof value.groupsError !== "string" || !/^[A-Z0-9_]{1,96}$/.test(value.groupsError))) || (value.activationCredits !== null && !Number.isSafeInteger(value.activationCredits)) || (value.providerTotal !== null && !Number.isSafeInteger(value.providerTotal)) || (value.indexedAt !== null && (typeof value.indexedAt !== "string" || !Number.isFinite(Date.parse(value.indexedAt)))) || typeof value.fetchedAt !== "string" || !Number.isFinite(Date.parse(value.fetchedAt)) || !isRecord(value.coverage) || !isRecord(value.counts)) throw invalid();
  if (value.delivery !== undefined && value.delivery !== "full" && value.delivery !== "prefix" && value.delivery !== "unchanged") throw invalid();
  if (value.licenses.some(row => !isRecord(row) || typeof row.id !== "string" || row.id.length === 0)) throw invalid();
  const coverage = value.coverage;
  const indexedRaw = coverage.indexedCount;
  const indexedCount = Number.isSafeInteger(indexedRaw) && (indexedRaw as number) >= 0 ? indexedRaw as number : null;
  const providerRaw = coverage.providerTotal;
  const providerTotal = providerRaw === null ? null : Number.isSafeInteger(providerRaw) && (providerRaw as number) >= 0 ? providerRaw as number : undefined;
  const delivery = value.delivery === "prefix" || value.delivery === "unchanged" ? value.delivery : "full";
  const rowCountOk = delivery === "unchanged" ? value.licenses.length === 0 : delivery === "prefix" ? value.licenses.length > 0 && value.licenses.length < (indexedCount ?? 0) : value.licenses.length === indexedCount;
  if ((coverage.state !== "complete" && coverage.state !== "building") || indexedCount === null || providerTotal === undefined || (coverage.metadataComplete !== undefined && typeof coverage.metadataComplete !== "boolean") || (coverage.detailsComplete !== undefined && typeof coverage.detailsComplete !== "boolean") || (coverage.state === "complete" && (typeof coverage.indexedAt !== "string" || !Number.isFinite(Date.parse(coverage.indexedAt)) || !rowCountOk || providerTotal !== indexedCount)) || (coverage.state === "building" && coverage.indexedAt !== null) || (value.providerTotal !== providerTotal) || (value.indexedAt !== (coverage.state === "complete" ? coverage.indexedAt : null))) throw invalid();
  if (coverage.state === "complete" && coverage.indexing !== undefined) {
    const indexing = coverage.indexing;
    const indexingCountRaw = isRecord(indexing) ? indexing.indexedCount : undefined;
    const indexingCount = Number.isSafeInteger(indexingCountRaw) && (indexingCountRaw as number) >= 0 ? indexingCountRaw as number : null;
    const indexingTotalRaw = isRecord(indexing) ? indexing.providerTotal : undefined;
    const indexingTotal = indexingTotalRaw === null ? null : Number.isSafeInteger(indexingTotalRaw) && (indexingTotalRaw as number) >= 0 ? indexingTotalRaw as number : undefined;
    if (!isRecord(indexing) || indexingCount === null || indexingTotal === undefined) throw invalid();
  }
  for (const key of ["all", "reporting", "leased", "bound", "flagged", "transit"]) {
    const count = value.counts[key];
    if (!Number.isSafeInteger(count) || (count as number) < 0) throw invalid();
  }
  return value as LicenseInventorySnapshot;
}

export function getLicenseInventorySnapshot(refresh = false, fetcher?: typeof fetch, signal?: AbortSignal, read?: { since?: string | null; view?: "head" | "full" }) {
  const params = new URLSearchParams();
  if (refresh) params.set("refresh", "1");
  else if (read?.since) params.set("since", read.since);
  else if (read?.view === "head") params.set("view", "head");
  const path = params.size ? `${LICENSE_INVENTORY_ROUTE}?${params.toString()}` : LICENSE_INVENTORY_ROUTE;
  return readEnvelope<LicenseInventorySnapshot>(path, fetcher, signal, 120000).then(envelope => envelope.data === null ? envelope : { ...envelope, data: validateLicenseInventorySnapshot(envelope.data) });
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
