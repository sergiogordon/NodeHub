import { verifyCCVAdmission, verifyCCVAdmissionWithLead, verifyCCVRevocation } from './license-pass-admission.mjs';
import { licensePassAdminToolsEnabledFromEnv, refusePassExtension, updatePassAlias } from './license-pass-admin-tools.mjs';
import { createAdminTermsCommands } from './license-pass-admin-terms.mjs';
import { createD1AdminTermsPreviews } from './storage/d1-license-pass-admin-terms.mjs';
import { createD1OperatorBulkWritePacer } from './storage/d1-license-pass-operator-bulk-pacing.mjs';
import { createD1BulkItemLedger } from './storage/d1-license-pass-bulk-ledger.mjs';
import { executeAuditedBulkCreates } from './license-pass-operator-bulk-audited-create.mjs';
import { executeAuditedBulkRevokes } from './license-pass-operator-bulk-audited-revoke.mjs';
import { LICENSE_PASS_REVOKE_ROUTE, LICENSE_PASS_OPERATOR_REVOKE_ROUTE, LICENSE_PASS_REVOKE_REASONS, authenticateOperatorRevoke, licensePassRevokeEnabledFromEnv } from './license-pass-revoke.mjs';
import { createKnowledgeExtractor } from './support-providers/knowledge-extraction.mjs';
import { createGoogleVision } from './support-providers/google-vision.mjs';
import { MESSAGE_INBOX_ROUTE, parseInboxQuery, readInboxPage, fixtureInboxPage } from './message-inbox.mjs';
import { ACCOUNT_SETTINGS_COMMAND, ACCOUNT_SETTINGS_ROUTE, createAccountSettings } from "./account-settings.mjs";
import { DASHBOARD_LAYOUTS_ROUTE, MAX_LAYOUT_BYTES, createDashboardLayoutStore, parseLayoutCommand } from "./dashboard-layouts.mjs";
import { createD1DashboardLayoutStore } from "./storage/d1-dashboard-layout-store.mjs";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { createServer } from "node:http";
import { APP_READ_ROUTES, VERIFIED_PUBLIC_ROUTE_CONTRACTS } from "./route-registry.mjs";
import { authenticatedReadsFixture as authenticatedFixture, bridgeConfigFixture as bridgeFixture, kycCountriesFixture } from "./fixtures.mjs";
import { createDemoFixture, demoAuthenticatedReadsFixture as demoFixtureSeed } from "./demo-fixture.mjs";
import { assertBridgeConfig, assertKycCountries, assertObservedRouteShape, assertAppEnvelope, healthResponse, availableResponse, unavailableResponse, normalizeBridgeRequests, normalizeKycStatus, normalizeMessagingConversation, normalizeMessagingSummary, normalizeRewardsWithdrawals, normalizeWalletSettings } from "./schemas.mjs";
import { BffError, createVerifiedReadClient } from "./upstream-client.mjs";
import { createLocalAuthBroker, LocalAuthError } from "./local-auth.mjs";
import { createProviderHttp, ProviderError } from "./provider-http.mjs";
import { automationRouteErrorResponse } from "./automation-route-error.mjs";
import { createWalletSessions } from "./wallet-session.mjs";
import { createEncryptedFileWalletSessionStore, createWalletSessionStore } from "./wallet-session-store.mjs";
import { createD1WalletSessionStore } from "./storage/d1-session-store.mjs";
import { storageKeyFromEnv } from "./storage/cloudflare-crypto.mjs";
import { STORAGE_REKEY_ROUTE, handleStorageRekeyRequest } from "./storage-rekey.mjs";
import { agentConfigFromEnv, startOptional } from "./agent/config.mjs";
import { createAgentContexts, withAgentContexts } from "./agent/contexts.mjs";
import { createAgentServiceVerifier } from "./agent/oidc.mjs";
import { createAgentService } from "./agent/service.mjs";
import { createFixtureLeaseProvider, createLeaseProvider, LEASE_SURVEY_PATHS } from "./agent/lease-provider.mjs";
import { createLeaseReview } from "./agent/lease-review.mjs";
import { createAgentLeaseStore, leaseRefKey } from "./agent/lease-store.mjs";
import { AGENT_ROUTE_PREFIX, createFixtureAgentMessaging, createInternalReader, handleAgentRoute } from "./agent/routes.mjs";
import { createD1AgentStore, createMemoryAgentStore } from "./agent/store.mjs";
import { polishUloReplyDraft } from "./ulo-reply-style.mjs";
import { createD1AuthSecurityStore } from "./storage/d1-auth-security-store.mjs";
import { createD1TenantDirectory } from "./storage/d1-tenant-store.mjs";
import { createD1EarningLicenseSnapshotStore } from "./storage/d1-earning-history-store.mjs";
import { createD1AuditStore } from "./storage/d1-audit-store.mjs";
import { createD1FleetScanJobStore } from "./storage/d1-fleet-scan-store.mjs";
import { createD1LicenseIndexStore } from "./storage/d1-license-index-store.mjs";
import { createD1LeaseExtensionStore } from "./storage/d1-lease-extension-store.mjs";
import { createD1IntegrationTokenStore, createMemoryIntegrationTokenStore } from "./storage/d1-integration-token-store.mjs";
import { createD1EarlyMatchInventoryStore, createMemoryEarlyMatchInventoryStore } from "./storage/d1-early-match-inventory-store.mjs";
import { EARLY_MATCH_VERIFY_ROUTE, INTEGRATION_TOKENS_REVOKE_ROUTE, INTEGRATION_TOKENS_ROUTE, createEarlyMatchIntegration } from "./early-match-verify.mjs";
import { createFleetScanJobStore, createFleetScanService } from "./fleet-scan-service.mjs";
import { assertTenantDirectory, createStorageRegistry } from "./storage/contract.mjs";
import { createLiveData } from "./live-data.mjs";
import { createEncryptedFileEarningLicenseSnapshotStore, createEarningLicenseSnapshotStore } from "./earning-license-history.mjs";
import { createAuditStore, createEncryptedFileAuditStore } from "./storage/audit-store.mjs";
import { createAuditLog } from "./audit-log.mjs";
import { TenantDirectoryError, createEncryptedFileTenantDirectory, createTenantDirectory } from "./tenant-directory.mjs";
import { ALIAS_COMMAND_CONTRACT, ALIAS_ROUTES, createAliasCommands } from "./license-alias.mjs";
import { LICENSE_EVALUATE_ROUTE, createLicenseEvaluator } from "./license-evaluate.mjs";
import { LICENSE_GROUP_ROUTES, createLicenseGroupCommands } from "./license-groups.mjs";
import { LEASE_ACTION_CONFIRM_ROUTE, LEASE_ACTION_PREVIEW_ROUTE, createLeaseActionPreviews } from "./lease-action-preview.mjs";
import { LICENSE_MANAGEMENT_ROUTE } from "./license-management.mjs";
import { MESSAGING_CONFIRM_ROUTE, MESSAGING_IDEMPOTENCY_ACCEPTED, MESSAGING_PREVIEW_ROUTE, MESSAGING_READ_ROUTE, MESSAGING_ROUTES, createLicenseMessaging, normalizeMessageBody, parseMessagingQuery } from "./license-messaging.mjs";
import { createDurableLicenseMessaging, HOSTED_MESSAGING_CONTRACT } from "./durable-license-messaging.mjs";
import { createD1MessagingOutbox } from "./storage/d1-messaging-outbox.mjs";
import { MESSAGING_BROADCAST_AUDIENCE_ROUTE, MESSAGING_BROADCAST_CONFIRM_ROUTE, MESSAGING_BROADCAST_PREVIEW_ROUTE, MESSAGING_BROADCAST_ROUTES, createMessagingBroadcast } from "./license-broadcast.mjs";
import { MESSAGE_ASSIST_BATCH_ROUTE, MESSAGE_ASSIST_DRAFT_ROUTE, MESSAGE_ASSIST_ROUTES, createMessageAssist, parseMessageAssistBatchQuery } from "./message-assist.mjs";
import { assertProductionConfig } from "./production-config.mjs";
import { createLicenseDirectory, LICENSE_DIRECTORY_GROUPS_ROUTE, LICENSE_DIRECTORY_SEARCH_ROUTE, LICENSE_INVENTORY_ROUTE, LICENSE_INDEX_PROGRESS_ROUTE } from "./license-directory.mjs";
import { addPendingAllocation, createPendingUnlockAccumulator, pendingUnlockEntry } from "./pending-rewards.mjs";
import { DAILY_ALLOCATIONS_ROUTE, fixtureDailyAllocationBatch, parseDailyAllocationsQuery, parseInstant, readDailyAllocationBatch } from "./daily-allocations.mjs";
import { TASK_ALLOCATIONS_ROUTE, TASK_REPORT_ROUTE, parseTaskListQuery, parseTaskReportQuery, readyPage, readyWindow, storeReadyReport } from "./task-report.mjs";
import { LICENSE_INVENTORY_BATCH_ROUTE, fixtureLicenseInventoryBatch } from "./license-inventory-batch.mjs";
import { licensePassOwnerActivateBlockedDuringIssuingFreeze } from "./license-pass-issuing-freeze.mjs";
import { LICENSE_PASS_LIST_ROUTE, LICENSE_PASS_ACTIVITY_ROUTE, LICENSE_PASS_ACTIVATE_ROUTE, LICENSE_PASS_CLAIM_HEADER, LICENSE_PASS_CLAIM_ROUTE, LICENSE_PASS_CONFIG_ROUTE, LICENSE_PASS_HOSTED_REQUEST_PATH_PREFIX, LICENSE_PASS_PASS_ROUTE_PREFIX, LICENSE_PASS_RECONCILE_ROUTE, LICENSE_PASS_REPLAY_ROUTE, LICENSE_PASS_REQUEST_ROUTE, LICENSE_PASS_WIDGET_ROUTE_PREFIX, createInMemoryLicensePassStore, createLicensePass } from "./license-pass.mjs";
import { LICENSE_PASS_EMBED_PATH, LICENSE_PASS_WIDGET_ROOT_PATH, isLicensePassWidgetScriptPath, licensePassEmbedContentSecurityPolicy, licensePassEmbedDocument, licensePassHostedRequestContentSecurityPolicy, licensePassHostedRequestDocument, licensePassWidgetAssetHeaders, licensePassWidgetScript } from "./license-pass-widget.mjs";
import {
  LICENSE_PASS_CREATE_LEASE_COMMAND,
  LICENSE_PASS_SETTINGS_COMMAND,
  endedLeasePoolRelease,
  licensePassWriteGate,
  walletInventoryLicensePassWriteCommands,
  walletInventoryLicensePassWriteGate,
} from "./license-pass-provider.mjs";
import { cap1PilotIssuingEnabled } from "./license-pass-cap1-pilot.mjs";
import { createD1LicensePassStore } from "./storage/d1-license-pass-store.mjs";
import { createD1SupportBrainStore } from "./storage/d1-support-brain-store.mjs";
import { createD1SupportAISettingsStore } from "./storage/d1-support-ai-settings.mjs";
import { createD1AiRunLedger } from "./storage/d1-ai-run-ledger.mjs";
import { createMeteredAiRun } from "./ai-run-meter.mjs";
import { DEFAULT_PLAN_ID, effectivePlanId, getPlanDefinition } from "./entitlements.mjs";
import { supportPilotForTenant } from "./support-pilot-budget.mjs";
import { LUNA_SETTINGS_ROUTE, createLunaSettings, authorizeLunaDelivery, isGatewayRevision, lunaRatesCurrent, platformSupportFundingAvailable } from "./support-ai-settings.mjs";
import { createD1MessageScanStore } from "./storage/d1-message-scan-store.mjs";
import { createD1RewardReviewStore } from "./storage/d1-reward-review-store.mjs";
import { createD1UloReplyStore } from "./storage/d1-ulo-reply-store.mjs";
import { createD1GrokBroadcastStore } from "./storage/d1-grok-broadcast-store.mjs";
import { createUloReplyDraftPreparer } from "./ulo-reply-brain.mjs";
import {
  applySupportReplyStyleToResult,
  createSupportReplyOpenAIProvider,
  enrichSupportReplyBrainInput,
  polishSupportReplyDraftText,
  supportReplyPolicyPackWithExtra,
  wrapBrainWithSupportReplyStyle,
} from "./support-reply-draft.mjs";
import {
  createUloReplyAutomation,
  ULO_REPLY_COMPOSE_ROUTE,
  ULO_REPLY_DECIDE_ROUTE,
  ULO_REPLY_PENDING_ROUTE,
  ULO_REPLY_QUEUE_ROUTE,
  ULO_REPLY_REOPEN_ROUTE,
  ULO_REPLY_RESOLVE_ROUTE,
  ULO_REPLY_ROUTES,
  uloReplyGlobalConfig,
} from "./ulo-reply-automation.mjs";
import {
  createGrokBroadcastAutomation,
  GROK_BROADCAST_AUDIENCE_ROUTE,
  GROK_BROADCAST_CREATE_ROUTE,
  GROK_BROADCAST_ROUTES,
  GROK_BROADCAST_SEND_ROUTE,
  GROK_BROADCAST_STATUS_ROUTE,
  grokBroadcastGlobalConfig,
} from "./grok-broadcast-automation.mjs";
import {
  createGrokStaleLeaseReport,
  GROK_STALE_REPORT_ROUTE,
  staleReportQueryShapeValid,
} from "./grok-stale-lease-report.mjs";
import { createGrokLicenseMetrics, GROK_LICENSE_METRICS_ROUTE, licenseMetricsQueryShapeValid } from "./grok-license-metrics.mjs";
import {
  bulkStaleReportCsv,
  createGrokBulkStaleLeaseReport,
  GROK_BULK_STALE_REPORT_ROUTE,
  GROK_BULK_STALE_REPORT_RESULTS_ROUTE,
  GROK_BULK_STALE_REPORT_STATUS_ROUTE,
  parseBulkStaleReportQuery,
  parseBulkStaleReportRequest,
} from "./grok-bulk-stale-lease-report.mjs";
import { createD1GrokBulkStaleReportStore } from "./storage/d1-grok-bulk-stale-report-store.mjs";
import {
  createGrokStaleLeaseRevoke,
  GROK_STALE_REVOKE_DRY_RUN_ROUTE,
  GROK_STALE_REVOKE_EXECUTE_ROUTE,
  GROK_STALE_REVOKE_MAX_BODY_BYTES,
  grokStaleRevokeConfig,
  parseStaleRevokeDryRunBody,
  parseStaleRevokeExecuteBody,
} from "./grok-stale-lease-revoke.mjs";
import { createCcvClaimStatusResolver } from "./ccv-claim-status-client.mjs";
import { createD1GrokStaleRevokeStore, createMemoryGrokStaleRevokeStore, createUnavailableGrokStaleRevokeStore } from "./storage/d1-grok-stale-revoke-store.mjs";
import {
  createEarningsDailyAutomation,
  EARNINGS_DAILY_DEFAULT_TIME_ZONE,
  EARNINGS_DAILY_ROUTE,
} from "./earnings-daily-automation.mjs";
import {
  createGrokLeaseExtend,
  grokLeaseExtendConfig,
  GROK_LEASE_EXTEND_ROUTE,
  parseGrokLeaseExtendBody,
  parseGrokLeaseExtendQuery,
} from "./grok-lease-extend.mjs";
import {
  createGrokLicensePassReadyPool,
  grokLicensePassReadyPoolConfig,
  GROK_LICENSE_PASS_READY_LIMIT_ROUTE,
  GROK_LICENSE_PASS_REPLENISH_ROUTE,
  parseGrokLicensePassReadyLimitBody,
  parseGrokLicensePassReplenishBody,
} from "./grok-license-pass-ready-pool.mjs";
import { createD1GrokLeaseExtendStore, createMemoryGrokLeaseExtendStore } from "./grok-lease-extend-store.mjs";
import { assertGrokTenantId, GROK_SIGNATURE_HEADER, GROK_TIMESTAMP_HEADER, parseGrokBotSecret, verifyGrokBotRequest } from "./ulo-reply-hmac.mjs";
import { createRewardReviewStore } from "./reward-review-store.mjs";
import { createRewardReviewService, AUTOMATION_PREFERENCES_ROUTE, AUTOMATION_RETRY_ROUTE, AUTOMATION_RUN_ROUTE, AUTOMATION_STATUS_ROUTE, REWARD_REVIEW_DRAFTS_ROUTE, REWARD_REVIEW_EXPORT_ROUTE, REWARD_REVIEW_ROUTE, REWARD_REVIEW_SUMMARY_ROUTE } from "./reward-review-service.mjs";
import { parseRewardCaseUpdate, parseRewardDraftRequest, parseRewardDraftUpdate } from "./reward-review.mjs";
import { SUPPORT_BRAIN_CONTEXT_ROUTE, SUPPORT_BRAIN_DRAFT_ROUTE, SUPPORT_BRAIN_FEEDBACK_ROUTE, SUPPORT_BRAIN_ROUTES, createInMemorySupportBrainStore, createSupportBrain, parseSupportBrainDraftQuery } from "./support-brain.mjs";
import { unknownSupportFact, projectSupportKyc, projectSupportWithdrawals } from "./support-data.mjs";
import { SUPPORT_RUNS_ROUTE, createSupportRuns, parseSupportRunCreate, supportConversationScope } from "./support-runs.mjs";
import { KNOWLEDGE_ROUTE, SHARED_POLICIES, retrieveKnowledge, createKnowledgeService } from './luna-knowledge.mjs';
import { createD1KnowledgeStore } from './storage/d1-luna-knowledge.mjs';
import { createD1GuideStore } from './storage/d1-luna-guides.mjs';
import { createGuideService, GUIDE_UPLOAD_MAX_BODY_BYTES } from './luna-guides.mjs';
import { GATEWAY_ORIGIN, createDraftSettings, gatewayDraftConfigFromEnv } from "./support-gateway.mjs";
import { createUnavailableSupportProvider } from "./support-providers/openai-responses.mjs";
import { createSyntheticSupportProvider } from "./support-providers/synthetic.mjs";
import { createSupportDecisionLayer } from "./typesafe-jev.mjs";
import { MESSAGE_SCAN_RETRY_ROUTE, MESSAGE_SCAN_ROUTE, MESSAGE_SCAN_ROUTES, MESSAGE_SCAN_STATUS_ROUTE, createMessageScanService, createMessageScanStore, parseMessageScanStatusQuery } from "./message-scan.mjs";
import { BILLING_WEBHOOK_ROUTE, createBillingWebhookBoundary } from "./billing-boundary.mjs";
import { createStripeSignatureVerifier } from "./stripe-signature.mjs";
import { createD1BillingReconciliationLockStore, createD1StripeCheckoutReservationStore, createMemoryBillingReconciliationLockStore, createMemoryStripeCheckoutReservationStore } from "./storage/stripe-checkout-reservation-store.mjs";
import { createD1GrokHmacReplayStore, createMemoryGrokHmacReplayStore } from "./storage/grok-hmac-replay-store.mjs";
import { COMMUNITY_ROUTE } from './broadcast-community-policy.mjs';
import { createBroadcastCommunity } from './broadcast-community.mjs';
import { communityReviewAccess } from './broadcast-community-access.mjs';
import { createD1BroadcastCommunityStore } from './storage/d1-broadcast-community-store.mjs';
import { COMMUNITY_BACKGROUND_ACCEPTED, createBroadcastCommunityPlanner } from './broadcast-community-planner.mjs';
import { communityProductionExecutor } from './community-production-executor.mjs';
import { COMMUNITY_DELIVERY_ACCEPTED, createCommunityDelivery } from './broadcast-community-delivery.mjs';
import { createCommunityKnowledge } from './broadcast-community-knowledge.mjs';
import { BILLING_MAX_BODY_BYTES } from "./billing-limits.mjs";
import { BILLING_CHECKOUT_ROUTE, BILLING_INVOICES_ROUTE, BILLING_PORTAL_ROUTE, BILLING_STATUS_ROUTE, createStripeBilling, StripeBillingError } from "./stripe-billing.mjs";

// Vite may be opened as either loopback hostname. Keep both explicit
// development origins available; external origins still require a configured
// HTTPS allowlist entry.
const DEFAULT_ALLOWED_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173"];
// A Worker can evaluate module scope while it is being bundled or prewarmed,
// before its request clock is available. Keep the public fixture relative to
// the request day so a prewarmed epoch snapshot can never publish stale dates
// that the chart must reject as an incomplete history.
const demoFixture = demoFixtureSeed;
function refreshDemoFixture(now = Date.now()) {
  if (!Number.isFinite(now)) return false;
  const currentDay = new Date(now).toISOString().slice(0, 10);
  const fixtureDay = demoFixture?.statistics?.licenseDaily?.at(-1)?.date;
  if (fixtureDay === currentDay) return false;
  Object.assign(demoFixture, createDemoFixture(now));
  return true;
}
// Environment configuration is not sufficient authority for a real-account
// mutation. Two independent gates are required: the per-command
// source-controlled approval in the command registries (`license-alias.mjs`
// approves `licenses.update-alias`; `lease-actions.mjs` approves only
// `licenses.save-settings`) and the `UNETWORK_LIVE_MUTATIONS=1` deployment
// opt-in read here. An environment flag alone can never reach the provider, and
// an approval alone can never reach it in an un-opted-in deployment. Every
// approved command still confirms once and verifies with a fresh owned
// readback; review-only commands stay fail-closed in the registry.
// Messaging has an exact source-observed request and a bounded adapter, but
// remains an explicit loopback-only test opt-in until production hosting and
// provider idempotency evidence are accepted.
const LIVE_MESSAGING_COMMAND_IMPLEMENTED = true;
const DEFAULT_UPSTREAM_TIMEOUT_MS = 10_000;
const DEFAULT_UPSTREAM_MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_UPSTREAM_TIMEOUT_MS = 60_000;
const MAX_UPSTREAM_RESPONSE_BYTES = 8 * 1024 * 1024;
const LOCAL_AUTH_ROUTES = Object.freeze({
  "/api/dev-auth/challenge": Object.freeze({ method: "POST", originRequired: true }),
  "/api/dev-auth/verify": Object.freeze({ method: "POST", originRequired: true }),
  "/api/dev-auth/session": Object.freeze({ method: "GET", originRequired: false }),
  "/api/dev-auth/logout": Object.freeze({ method: "POST", originRequired: true }),
});
const LOCAL_AUTH_MAX_BODY_BYTES = 16 * 1024;
const ULO_REPLY_MAX_BODY_BYTES = 16 * 1024;
// A claim is three short strings and an owner action is a name, a terms line,
// and at most a bounded list of license or entry ids. 16 KiB is far above every
// one of those bodies and far below the point where the boundary has to hold a
// caller's chosen amount of memory.
const LICENSE_PASS_MAX_BODY_BYTES = 16 * 1024;
// Stripe caps a webhook payload well below `BILLING_MAX_BODY_BYTES`; the bound is
// shared with the verifier and the boundary so the route cannot accept a body the
// signature check would later refuse (or the reverse). The comment on the shared
// constant carries the reasoning.

// A live route is not enabled by method alone. The adapter also requires a
// response validator so a provider-side shape change cannot silently become
// application data.
const VERIFIED_PUBLIC_READ_CLIENT_CONTRACTS = Object.freeze({
  "kyc.countries": Object.freeze({ ...VERIFIED_PUBLIC_ROUTE_CONTRACTS["kyc.countries"], validate: assertKycCountries }),
  "bridge.config": Object.freeze({ ...VERIFIED_PUBLIC_ROUTE_CONTRACTS["bridge.config"], validate: assertBridgeConfig }),
});

/**
 * Environment flags express deployment intent only. A provider write can be
 * enabled here only after the source-controlled approval boundary in the
 * provider contract has been flipped as part of a reviewed change.
 */
export function createGrokBroadcastContactCallback({ enabled, contactReservedBeforeDispatch = false, communityAccess, broadcastCommunity, readOwnedMessagingTarget }) {
  // Hosted messaging already reserves the verified target's contact before its
  // sole provider POST. A second lookup after delivery could resolve a new lease
  // and record contact against a different ULO, or fail after the sent commit.
  if (enabled !== true || contactReservedBeforeDispatch || typeof communityAccess?.allows !== "function"
    || typeof broadcastCommunity?.recordContact !== "function" || typeof readOwnedMessagingTarget !== "function") return undefined;
  return async (session, { licenseId }) => {
    if (!communityAccess.allows(session)) return;
    const target = await readOwnedMessagingTarget(session, { licenseId });
    const uloUserId = target?.eligibility?.uloUserId;
    if (typeof uloUserId !== "string" || !/^[A-Za-z0-9_-]{1,160}$/.test(uloUserId)) return;
    await broadcastCommunity.recordContact(session, target);
  };
}

export function licensePassIssuingEnabledFromEnv(env = {}) {
  return cap1PilotIssuingEnabled(env) || walletInventoryLicensePassWriteGate({ env }).enabled === true;
}

export function licensePassWritesFrozenFromEnv(env = {}) {
  const flag = env.NODEHUB_LICENSE_PASS_WRITES_FROZEN;
  if (flag !== undefined && flag !== "0" && flag !== "1") throw new Error("LICENSE_PASS_FREEZE_CONFIG_INVALID");
  return flag === "1";
}

function earningLicenseSnapshotStoreFromEnv(env) {
  const db = d1DatabaseFromEnv(env);
  if (db) return createD1EarningLicenseSnapshotStore({ db, storageKey: requireStorageKey(env) });
  const filePath = env.NODEHUB_EARNING_HISTORY_PATH;
  const encodedKey = env.NODEHUB_EARNING_HISTORY_KEY;
  if (filePath === undefined && encodedKey === undefined) return createEarningLicenseSnapshotStore();
  if (typeof filePath !== "string" || typeof encodedKey !== "string" || !/^[a-f0-9]{64}$/i.test(encodedKey)) {
    throw new Error("EARNING_SNAPSHOT_STORAGE_CONFIG_INVALID");
  }
  return createEncryptedFileEarningLicenseSnapshotStore({ filePath, encryptionKey: Buffer.from(encodedKey, "hex") });
}

/**
 * The audit trail is observability, not state the product reads back, so it is
 * the one store the Node profile does not require: without a configured path the
 * trail stays in memory and the dashboard behaves exactly as it did before. A
 * D1 deployment always selects the D1 adapter, because a Worker has no persistent
 * filesystem and a "successful" file write there would be a lie.
 */
function auditStoreFromEnv(env) {
  const db = d1DatabaseFromEnv(env);
  if (db) return createD1AuditStore({ db, storageKey: requireStorageKey(env) });
  const filePath = env.NODEHUB_AUDIT_STORE_PATH;
  const encodedKey = env.NODEHUB_AUDIT_STORE_KEY;
  if (filePath === undefined && encodedKey === undefined) return createAuditStore();
  if (typeof filePath !== "string" || typeof encodedKey !== "string" || !/^[a-f0-9]{64}$/i.test(encodedKey)) {
    throw new Error("AUDIT_STORE_CONFIG_INVALID");
  }
  return createEncryptedFileAuditStore({ filePath, encryptionKey: Buffer.from(encodedKey, "hex") });
}

/**
 * The fleet-scan job store.
 *
 * The Cloudflare profile gets the D1 adapter, so a job started in one isolate is
 * visible to a consumer in another and survives a redeploy. The Node profile
 * keeps the in-memory store it has always had, exactly as it keeps the
 * in-memory audit store: it is one process, and its jobs are its own. There is
 * no file-backed variant, because a job record is small, short-lived (terminal
 * jobs are kept for fifteen minutes) and never the only copy of anything —
 * unlike a session or a tenant, nothing else can rebuild it.
 */
function fleetScanJobStoreFromEnv(env) {
  const db = d1DatabaseFromEnv(env);
  if (db) return createD1FleetScanJobStore({ db, storageKey: requireStorageKey(env) });
  return createFleetScanJobStore();
}

/**
 * The account-wide license index.
 *
 * The Cloudflare profile gets the D1 adapter, so an index an earlier invocation
 * half-built is resumed by the next one and a finished one is served without a
 * single upstream inventory read while it is fresh. There is deliberately no
 * in-memory or file-backed variant: the Node profile keeps the in-process build
 * it has always had, and with no store the directory behaves exactly as it did
 * before this adapter existed, including its fail-closed subrequest budget.
 */
function licenseIndexStoreFromEnv(env) {
  const db = d1DatabaseFromEnv(env);
  if (db) return createD1LicenseIndexStore({ db, storageKey: requireStorageKey(env) });
  return null;
}

function leaseExtensionStoreFromEnv(env) {
  const db = d1DatabaseFromEnv(env);
  if (db) return createD1LeaseExtensionStore({ db, storageKey: requireStorageKey(env) });
  return null;
}

function integrationTokenStoreFromEnv(env) {
  const db = d1DatabaseFromEnv(env);
  if (db) return createD1IntegrationTokenStore({ db });
  return createMemoryIntegrationTokenStore();
}

/**
 * Owner license identity for early-match verify. The Worker keeps the snapshot
 * in D1 so a request never pages `licenses_get_licenses`. The Node profile
 * keeps the same shape in memory; verify still falls back to a bounded live
 * read when nothing has been published.
 */
function earlyMatchInventoryStoreFromEnv(env) {
  const db = d1DatabaseFromEnv(env);
  if (db) return createD1EarlyMatchInventoryStore({ db });
  return createMemoryEarlyMatchInventoryStore();
}

/**
 * The License Pass Widget store.
 *
 * The Cloudflare profile gets the D1 adapter, so a published widget, its pool,
 * and a visitor's reservation survive an isolate recycle and a redeploy. The
 * Node profile keeps an in-memory store, like the fleet-scan job store: it is
 * one long-lived process, and the durable path for this feature is the D1
 * deployment. Unlike the session store there is deliberately no file-backed
 * variant, because a half-migrated deployment would report a widget as saved
 * while a Worker wrote it nowhere.
 */
function licensePassStoreFromEnv(env) {
  const db = d1DatabaseFromEnv(env);
  if (db) return createD1LicensePassStore({ db, storageKey: requireStorageKey(env), allowLegacyFrozenReads: licensePassWritesFrozenFromEnv(env) });
  return createInMemoryLicensePassStore();
}

/**
 * Support context is durable on Workers and in-memory in the Node profile.
 * The latter keeps local development simple while the D1 adapter ensures a
 * context, approved reply, or provenance record survives isolate recycle in
 * the deployed runtime.
 */
function supportBrainStoreFromEnv(env) {
  const db = d1DatabaseFromEnv(env);
  if (db) return createD1SupportBrainStore({ db, storageKey: requireStorageKey(env), runsEnabled: env.SUPPORT_ASSIST_ENABLED === "1" || env.SUPPORT_ASSIST_FIXTURE_RUNS === "1" || env.SUPPORT_ASSIST_SELF_SERVICE === "1" });
  // A memory-only rollback/development process cannot enforce a cumulative
  // paid pilot across restarts. Fail configuration before any provider call.
  if (env.SUPPORT_ASSIST_ENABLED === "1" || env.SUPPORT_ASSIST_SELF_SERVICE === "1") throw new ProviderError("SUPPORT_RUN_DURABLE_STORAGE_REQUIRED", 503);
  return createInMemorySupportBrainStore();
}

/** Manual message scans use the same Worker-D1 durability boundary as support
 * context. Node development keeps the bounded in-process store. */
function messageScanStoreFromEnv(env) {
  const db = d1DatabaseFromEnv(env);
  if (db) return createD1MessageScanStore({ db, storageKey: requireStorageKey(env) });
  return createMessageScanStore();
}

function uloReplyStoreFromEnv(env) {
  const db = d1DatabaseFromEnv(env);
  if (db) return createD1UloReplyStore({ db });
  return null;
}

function grokBroadcastStoreFromEnv(env) {
  const db = d1DatabaseFromEnv(env);
  if (db) return createD1GrokBroadcastStore({ db });
  return null;
}

function rewardReviewStoreFromEnv(env) {
  const db = d1DatabaseFromEnv(env);
  if (db) return createD1RewardReviewStore({ db });
  return createRewardReviewStore();
}

/**
 * A Cloudflare deployment is detected by the D1 binding, not by a hostname or
 * a flag, because the binding is the thing that makes persistence durable. When
 * it is present the file-backed adapters must not be selected: a Worker has no
 * persistent filesystem, so a "successful" file write would be a lie.
 */
function d1DatabaseFromEnv(env) {
  const db = env.DB;
  if (db === undefined || db === null) return null;
  if (typeof db !== "object" || typeof db.prepare !== "function" || typeof db.batch !== "function") throw new Error("D1_BINDING_INVALID");
  return db;
}

/**
 * The Cloudflare profile keeps one Worker Secret and derives a per-purpose key
 * from it, so the same 64-hex-character material the Node profile uses for
 * `*_STORE_KEY` works here without a second secret format. With only
 * `NODEHUB_STORAGE_KEY` set this is that string, unchanged. During a key
 * rotation (`NODEHUB_STORAGE_KEY_NEXT`) it is the keyring every store accepts:
 * new writes are sealed under the new key and old rows stay readable until
 * the operator re-key has rewritten them (see `server/storage-rekey.mjs`).
 */
// The two durable hosted shapes (D1 on Workers, libSQL on Vercel Functions).
// Both are checked by assertProductionConfig for a durable database, the
// storage key and the queue, so reviewed features gated on "a durable hosted
// deployment" apply to either; the Node profile stays excluded.
const DURABLE_HOSTED_DEPLOYMENTS = new Set(["cloudflare-workers", "vercel-functions"]);

function requireStorageKey(env) {
  return storageKeyFromEnv(env);
}

/**
 * A D1 deployment must not also carry filesystem store configuration. The
 * session store would move to D1 while the tenant and earning-history stores
 * stayed file-backed, and in a Worker a file write reports success without
 * persisting anything.
 */
function assertNoFilesystemStores(env) {
  const configured = [
    "NODEHUB_SESSION_STORE_PATH", "NODEHUB_SESSION_STORE_KEY",
    "NODEHUB_TENANT_STORE_PATH", "NODEHUB_TENANT_STORE_KEY",
    "NODEHUB_EARNING_HISTORY_PATH", "NODEHUB_EARNING_HISTORY_KEY",
    "NODEHUB_AUDIT_STORE_PATH", "NODEHUB_AUDIT_STORE_KEY",
  ].filter(name => env[name] !== undefined);
  if (configured.length > 0) throw new Error(`STORAGE_CONFIG_AMBIGUOUS:${configured.join(",")}`);
}

function walletSessionStoreFromEnv(env) {
  const db = d1DatabaseFromEnv(env);
  if (db) {
    return createD1WalletSessionStore({ db, storageKey: requireStorageKey(env) });
  }
  const filePath = env.NODEHUB_SESSION_STORE_PATH;
  const encodedKey = env.NODEHUB_SESSION_STORE_KEY;
  if (filePath === undefined && encodedKey === undefined) return createWalletSessionStore();
  if (typeof filePath !== "string" || typeof encodedKey !== "string" || !/^[a-f0-9]{64}$/i.test(encodedKey)) {
    throw new Error("WALLET_SESSION_STORAGE_CONFIG_INVALID");
  }
  return createEncryptedFileWalletSessionStore({ filePath, encryptionKey: Buffer.from(encodedKey, "hex") });
}

function walletAuthSecurityStoreFromEnv(env) {
  const db = d1DatabaseFromEnv(env);
  return db ? createD1AuthSecurityStore({ db, storageKey: requireStorageKey(env) }) : null;
}

function tenantDirectoryFromEnv(env) {
  const db = d1DatabaseFromEnv(env);
  if (db) return createD1TenantDirectory({ db, storageKey: requireStorageKey(env) });
  const filePath = env.NODEHUB_TENANT_STORE_PATH;
  const encodedKey = env.NODEHUB_TENANT_STORE_KEY;
  if (filePath === undefined && encodedKey === undefined) return createTenantDirectory();
  if (typeof filePath !== "string" || typeof encodedKey !== "string" || !/^[a-f0-9]{64}$/i.test(encodedKey)) {
    throw new Error("TENANT_DIRECTORY_STORAGE_CONFIG_INVALID");
  }
  return createEncryptedFileTenantDirectory({ filePath, encryptionKey: Buffer.from(encodedKey, "hex") });
}

function micros(value) {
  return value === null || value === undefined ? null : String(value);
}

/**
 * The License Pass Widget paths that are answered without NodeHub's own origin
 * allowlist. A partner embeds the widget on their own website, so the claim
 * arrives from an origin this deployment has never heard of; the widget token
 * and the visitor's own request key are the whole authorization, and no cookie
 * is accepted or sent. Every other route keeps the allowlist rejection exactly
 * as it was.
 */
function isPublicLicensePassRequest(pathname) {
  return isLicensePassWidgetScriptPath(pathname)
    || pathname === LICENSE_PASS_EMBED_PATH
    || pathname === LICENSE_PASS_CLAIM_ROUTE
    || pathname === LICENSE_PASS_REQUEST_ROUTE
    || pathname === LICENSE_PASS_REPLAY_ROUTE
    || pathname === LICENSE_PASS_REVOKE_ROUTE
    || pathname.startsWith(LICENSE_PASS_WIDGET_ROUTE_PREFIX)
    || pathname.startsWith(LICENSE_PASS_PASS_ROUTE_PREFIX)
    || pathname.startsWith(LICENSE_PASS_HOSTED_REQUEST_PATH_PREFIX);
}

// The Node host's socket address is authoritative there. In the Worker bridge
// it is populated from the edge's trusted `cf-connecting-ip` value. The raw
// header is only a fallback for older adapters that do not expose a socket
// address; it is used only as an ephemeral rate-limit key and is never logged
// or persisted as allocation data.
function publicLicensePassClientKey(req) {
  const forwarded = req.socket?.remoteAddress;
  if (typeof forwarded === "string" && forwarded.length > 0) return forwarded.slice(0, 256);
  const edge = req.headers?.["cf-connecting-ip"];
  return typeof edge === "string" && edge.length > 0 ? edge.slice(0, 256) : "anonymous";
}

/**
 * A public widget answer: `access-control-allow-origin: *` and no credentials,
 * because the caller is a page on the tenant's site rather than a NodeHub
 * origin. The claim key travels in a request header, so the response needs no
 * `Vary` beyond `Origin`, and nothing here is cacheable: the body is either a
 * refusal or a credential the visitor is about to be shown once.
 */
function publicWidgetJson(res, status, body, requestId) {
  res.setHeader("access-control-allow-origin", "*");
  res.setHeader("vary", "Origin");
  // The public API is fetched from a partner origin. CORP `same-origin` would
  // let the CORS headers look correct while a browser still blocks the body.
  res.__nodehubCrossOriginResourcePolicy = "cross-origin";
  res.setHeader("cross-origin-resource-policy", "cross-origin");
  json(res, status, body, requestId);
}

function fixtureSourceStatus(pathname) {
  return APP_READ_ROUTES[pathname].sources.map((id) => ({ id, state: "ok" }));
}

const FIXTURE_MESSAGING_LICENSE_ID = "fixture-license-1";

/**
 * The one synthetic license the fixture pool can actually dispense.
 *
 * The captured account holds exactly one license and it is leased to a device,
 * so a faithful fixture would have an empty pool and no local path could ever
 * exercise a claim. This row is deliberately a second, clearly named id rather
 * than a rewritten copy of the captured one: the captured license stays
 * ineligible, and the demo pool is honest about being synthetic.
 */
const FIXTURE_LICENSE_PASS_LICENSE_ID = "fixture-pass-license-1";
/** The demo tenant the fixture widget belongs to. It is not an `acct_` row. */
const FIXTURE_LICENSE_PASS_TENANT_ID = "acct_fixture_license_pass_widget_00000000";

function fixtureLicensePassTargets(licenseIds, fixture = authenticatedFixture) {
  assertObservedRouteShape("licenses.ids", fixture.licenses.ids);
  const wanted = new Set(licenseIds);
  const rows = [
    ...fixture.licenses.ids.map(({ id, alias, isBound, isLeased }) => ({ id, alias: alias ?? null, isBound, isLeased })),
    ...[FIXTURE_LICENSE_PASS_LICENSE_ID, "fixture-pass-license-2"].map((id, index) => ({ id, alias: index ? "Fixture pass license 2" : "Fixture pass license", isBound: false, isLeased: false, flagged: false, inTransit: false, ownerWalletAddress: DEMO_SESSION_WALLET_ADDRESS })),
  ];
  return rows.filter((row) => wanted.has(row.id));
}

function fixtureMessagingTarget(params, fixture = authenticatedFixture) {
  const selection = params instanceof URLSearchParams
    ? parseMessagingQuery(params)
    : parseMessagingQuery(new URLSearchParams({ licenseId: String(params?.licenseId ?? ""), page: String(params?.page ?? "") }));
  if (selection.page !== 1) throw new ProviderError("MESSAGING_TARGET_INVALID", 404);

  assertObservedRouteShape("licenses.ids", fixture.licenses.ids);
  assertObservedRouteShape("licenses.list", fixture.licenses.list);
  assertObservedRouteShape("lease.id-by-license", fixture.licenses.leaseDetails);
  assertObservedRouteShape("messaging.eligibility", fixture.messagingDetail.eligibility);
  assertObservedRouteShape("messaging.conversation-for-lease", fixture.messagingDetail.conversationForLease);
  assertObservedRouteShape("messaging.conversation", fixture.messagingDetail.conversation);

  const license = fixture.licenses.list.find((row) => row.id === selection.licenseId);
  if (fixture === authenticatedFixture && selection.licenseId !== FIXTURE_MESSAGING_LICENSE_ID) throw new ProviderError("MESSAGING_TARGET_INVALID", 404);
  const eligibility = fixture.messagingDetail.eligibility.find((row) => fixture === authenticatedFixture
    ? row.activeLeaseId === fixture.licenses.leaseDetails.leaseCode
    : row.uloUserId === license?.leaseUserId);
  if (!license || license.isLeased !== true || !eligibility) throw new ProviderError("MESSAGING_NO_ACTIVE_LEASE", 409);
  const lease = fixture === authenticatedFixture
    ? fixture.licenses.leaseDetails
    : { leaseCode: eligibility.activeLeaseId, startAt: license.createdAt, endAt: license.leaseTo };
  const conversationId = eligibility.conversationId;
  const conversationForLease = fixture === authenticatedFixture
    ? fixture.messagingDetail.conversationForLease
    : { id: conversationId, leaseId: lease.leaseCode, unoUserId: eligibility.unoUserId, uloUserId: eligibility.uloUserId, createdAt: lease.startAt, updatedAt: new Date().toISOString(), unoBlockedAt: null, uloBlockedAt: null, unoLastReadAt: new Date(Date.now() - 86_400_000).toISOString(), uloLastReadAt: null };
  const conversation = fixture.supportConversationRecords?.[conversationId] ?? (fixture === authenticatedFixture
    ? fixture.messagingDetail.conversation
: { conversation: { id: conversationId, leaseId: lease.leaseCode, unoUserId: eligibility.unoUserId, uloUserId: eligibility.uloUserId, licenseId: license.id, createdAt: lease.startAt, updatedAt: new Date().toISOString(), unoBlockedAt: null, uloBlockedAt: null, unoLastReadAt: new Date(Date.now() - 86_400_000).toISOString(), uloLastReadAt: null }, messages: [{ id: `${conversationId}-message-1`, body: "Hi, my node went offline after I restarted my router. The app is open and connected to Wi-Fi now. What should I check next?", sentAt: new Date(Date.now() - 3_600_000).toISOString(), senderUserId: eligibility.uloUserId, readAt: null }], hasMore: false, userRole: "uno", isArchived: false, myOptIn: true, theirOptIn: true });

  return {
    licenseId: license.id,
    alias: license.alias,
    leaseId: lease.leaseCode,
    leaseStartAt: lease.startAt,
    leaseEndAt: lease.endAt,
    conversationId,
    conversation: conversationForLease,
    eligibility,
    status: {
      isBound: license.isBound,
      isLeased: license.isLeased,
      flagged: license.flagged,
      attested: license.attested,
      isOnline: null,
    uptime: license.uptime ?? null,
      deviceName: null,
    },
    conversationRecord: conversation,
  };
}

function fixtureMessagingData(params, fixture = authenticatedFixture, supportFixture = false) {
  const target = fixtureMessagingTarget(params, fixture);
  const eligibility = target.eligibility;
  return {
    version: 1,
    route: MESSAGING_READ_ROUTE,
    state: "ok",
    data: {
      source: "synthetic-fixture",
      sendingEnabled: false,
      replyAssist: { mode: supportFixture ? "model" : "legacy", provider: "synthetic-support", model: "synthetic-2026-09-29" },
      licenseId: target.licenseId,
      conversationRef: supportConversationScope([eligibility.unoUserId, eligibility.unoUserId, eligibility.uloUserId, target.licenseId, target.leaseId, target.conversationId]),
      draftScope: supportConversationScope([eligibility.unoUserId, eligibility.unoUserId, eligibility.uloUserId, target.licenseId, target.leaseId, target.conversationId]),
      alias: target.alias,
      lease: { startAt: target.leaseStartAt, endAt: target.leaseEndAt },
      eligibility: {
        isEligible: eligibility.isEligible,
        reason: eligibility.reason,
        myOptedIn: eligibility.unoOptedIn,
        theirOptedIn: eligibility.uloOptedIn,
      },
      conversation: normalizeMessagingConversation(target.conversationRecord, {
        licenseId: target.licenseId,
        leaseId: target.leaseId,
        subjectId: eligibility.unoUserId,
      }),
      fetchedAt: new Date().toISOString(),
    },
    sources: [
      { id: "licenses.ids", state: "ok" },
      { id: "licenses.list", state: "ok" },
      { id: "lease.id-by-license", state: "ok" },
      { id: "messaging.conversation-for-lease", state: "ok" },
      { id: "messaging.eligibility", state: "ok" },
      { id: "messaging.conversation", state: "ok" },
    ],
  };
}

function fixtureMessagingPreview(body, fixture = authenticatedFixture) {
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 3 || typeof body.licenseId !== "string" || !Number.isInteger(body.page) || typeof body.body !== "string") {
    throw new ProviderError("MESSAGING_REQUEST_INVALID", 400);
  }
  const selection = new URLSearchParams({ licenseId: body.licenseId, page: String(body.page) });
  const data = fixtureMessagingData(selection, fixture).data;
  if (data.eligibility.isEligible !== true) throw new ProviderError("MESSAGING_NOT_ELIGIBLE", 409);
  const messageBody = normalizeMessageBody(body.body);
  const expiresAt = Date.now() + 120000;
  return {
    state: "preview",
    confirmationId: randomBytes(32).toString("base64url"),
    licenseId: data.licenseId,
    alias: data.alias,
    messageLength: messageBody.length,
    expiresAt: new Date(expiresAt).toISOString(),
    confirmationRequired: true,
    readbackRequired: true,
    liveAccepted: false,
  };
}

export function supportBrainEvidenceForTarget(target) {
  const status = target?.status ?? {};
  const eligibility = target?.eligibility ?? {};
  return {
    leaseState: status.isLeased === true ? "leased" : status.isLeased === false ? "not_leased" : undefined,
    boundState: status.isBound === true ? "bound" : status.isBound === false ? "unbound" : undefined,
    attestationState: status.attested === true ? "attested" : status.attested === false ? "not_attested" : undefined,
    deviceState: status.deviceName ?? undefined,
      // The current inventory projection supplies no uptime period. Do not
      // turn that unwindowed value into a customer-facing measurement.
      uptime: typeof status.uptime === "number" && target?.uptimeWindow ? status.uptime : undefined,
      uptimeWindow: target?.uptimeWindow ?? undefined,
      observedAt: target?.sourceObservedAt ?? null,
      readAt: target?.readObservedAt ?? null,
    lastCheckIn: status.lastCheckIn ?? undefined,
    rewardWindows: target?.rewardWindows ?? undefined,
    pendingRewards: target?.pendingRewards ?? undefined,
    taskState: target?.taskState ?? undefined,
    withdrawalStatus: target?.withdrawalStatus ?? undefined,
    withdrawalReference: target?.withdrawalReference ?? undefined,
    offerEligibility: target?.offerEligibility ?? undefined,
      accountState: eligibility.isEligible === true ? "messaging_eligible" : eligibility.reason ?? "unknown",
      onlineState: typeof status.isOnline === "boolean" ? status.isOnline : undefined,
      providerFlag: typeof status.flagged === "boolean" ? status.flagged : undefined,
      leaseWindow: target?.leaseStartAt && target?.leaseEndAt ? { startAt: target.leaseStartAt, endAt: target.leaseEndAt } : undefined,
    leaseEndAt: target?.leaseEndAt ?? undefined,
  };
}

function supportBrainThreadInput(session, target, conversation, { threadId = null, evidence = null } = {}) {
  const messages = Array.isArray(conversation?.messages) ? conversation.messages : [];
  return {
    tenantId: session?.tenantId ?? session?.subjectId,
    threadId: threadId ?? target?.conversationId ?? target?.licenseId,
    conversationId: target?.conversationId ?? null,
    licenseId: target?.licenseId ?? null,
    participantIdentity: conversation?.conversation?.uloUserId ?? null,
    messages,
    evidence: evidence ?? supportBrainEvidenceForTarget(target),
  };
}

function polishMessageAssistData(data) {
  if (!data || typeof data.draft !== "string" || !data.draft.trim()) return data;
  const draft = polishSupportReplyDraftText(data.draft, { trimSentences: false });
  return draft === data.draft ? data : { ...data, draft };
}

function polishMessageAssistEnvelope(envelope) {
  if (!envelope?.data) return envelope;
  if (Array.isArray(envelope.data.items)) {
    const items = envelope.data.items.map(item => polishMessageAssistData(item));
    const changed = items.some((item, index) => item !== envelope.data.items[index]);
    if (!changed) return envelope;
    return { ...envelope, data: { ...envelope.data, items } };
  }
  const data = polishMessageAssistData(envelope.data);
  if (data === envelope.data) return envelope;
  return { ...envelope, data };
}

async function prepareInAppSupportReplyDraft(brain, session, target, conversation, { threadId, loadLicenseMetrics }) {
  const baseInput = supportBrainThreadInput(session, target, conversation, { threadId });
  const { input, styleContext } = await enrichSupportReplyBrainInput({
    session,
    target,
    baseInput,
    loadLicenseMetrics,
  });
  const result = await brain.prepare(input);
  return applySupportReplyStyleToResult(result, styleContext);
}

function fixtureWithdrawals(fixture = authenticatedFixture) {
  return normalizeRewardsWithdrawals(fixture.rewards.withdrawals).map((row) => ({
    date: row.createdAt,
    amountMicros: micros(row.amountMicros),
    source: "Rewards withdrawal",
    status: row.completedAt ? "Completed" : row.failedAt ? "Failed" : "Pending",
  }));
}

function fixtureDirectoryLicense(row, identity) {
  return {
    id: row.id,
    alias: row.alias ?? null,
    isBound: identity?.isBound ?? row.isBound ?? null,
    isLeased: identity?.isLeased ?? row.isLeased ?? null,
    flagged: row.flagged ?? null,
    attested: row.attested ?? null,
    deviceName: row.deviceName ?? null,
    isOnline: row.isOnline ?? null,
    uptime: row.uptime ?? null,
    chainId: row.chainId ?? null,
    inTransit: row.inTransit ?? null,
    activationStartAt: row.activationStartAt ?? null,
    activationEndAt: row.activationEndAt ?? null,
    leaseFrom: row.leaseFrom ?? null,
    leaseTo: row.leaseTo ?? null,
    validationLastSuccessAt: row.validationLastSuccessAt ?? null,
    attestationTier: row.attestationTier ?? null,
    flagReason: row.flagReason ?? null,
    distribution: null,
  };
}

function fixtureDashboardSummary(fixture = authenticatedFixture) {
  assertObservedRouteShape("rewards.balance", fixture.rewards.balance);
  assertObservedRouteShape("rewards.allocations-summary", fixture.rewards.allocationsSummary);
  assertObservedRouteShape("rewards.daily-statistics", fixture.rewards.dailyStatistics);
  assertObservedRouteShape("licenses.uno-summary", fixture.licenses.summary);
  assertObservedRouteShape("bridge.transit-assets", fixture.bridge.transitAssets);
  assertObservedRouteShape("bridge.requests", fixture.bridge.requests);
  assertBridgeConfig(bridgeFixture);

  const allocationSummary = fixture.rewards.allocationsSummary[0] ?? null;
  const licenseSummary = fixture.licenses.summary[0] ?? null;
  return {
    source: "synthetic-fixture",
    fetchedAt: new Date().toISOString(),
    token: { symbol: null, decimals: null },
    balanceMicros: micros(fixture.rewards.balance),
    pendingMicros: micros(allocationSummary?.pendingAmountMicros),
    recordedMicros: micros(allocationSummary?.totalAmountMicros),
    rewardWindows: {
      todayMicros: micros(allocationSummary?.todayAmountMicros),
      thisWeekMicros: micros(allocationSummary?.thisWeekAmountMicros),
      last7DaysMicros: micros(allocationSummary?.last7DaysAmountMicros),
    },
    daily: fixture.rewards.dailyStatistics.map((row) => ({ date: row.date, amountMicros: micros(row.sumMicros), allocationCount: row.allocationCount })),
    withdrawals: fixtureWithdrawals(fixture),
    licenseSummary,
    bridge: {
      configuredChainCount: bridgeFixture.chains.length,
      transitAssetCount: fixture.bridge.transitAssets.length,
      requestCount: fixture.bridge.requests.length,
    },
  };
}

// A fixed, obviously-fake wallet used only for the read-only synthetic demo.
// It is never derived from a real signature and never authorizes provider data.
const DEMO_SESSION_WALLET_ADDRESS = "0xd3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3";
const DEMO_SESSION_CHAIN_ID = 31337;
const PUBLIC_DEMO_COOKIE = "nodehub_demo";
const PUBLIC_DEMO_MAX_AGE_SECONDS = 3600;

function publicDemoCookieName(origin) {
  return `${origin.startsWith("https:") ? "__Host-" : ""}${PUBLIC_DEMO_COOKIE}`;
}

function serializePublicDemoCookie(origin, maxAge = PUBLIC_DEMO_MAX_AGE_SECONDS) {
  return `${publicDemoCookieName(origin)}=${maxAge > 0 ? "1" : ""}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${origin.startsWith("https:") ? "; Secure" : ""}`;
}

function hasPublicDemoCookie(origin, header = "") {
  const name = `${publicDemoCookieName(origin)}=`;
  return header.split(";").some(part => part.trim() === `${name}1`);
}

function demoSessionView() {
  return {
    source: "synthetic-fixture",
    authenticated: true,
    demo: true,
    walletAddress: DEMO_SESSION_WALLET_ADDRESS,
    chainId: DEMO_SESSION_CHAIN_ID,
    expiresAt: null,
  };
}

function fixtureData(pathname, { demoSessionEnabled = false } = {}) {
  switch (pathname) {
    case "/api/session": {
      const data = demoSessionEnabled
        ? demoSessionView()
        : { source: "synthetic-fixture", authenticated: false, subject: null };
      assertAppEnvelope(pathname, { version: 1, route: pathname, state: "ok", data, sources: fixtureSourceStatus(pathname) });
      return data;
    }
    case "/api/dashboard/summary":
      return fixtureDashboardSummary();
    case "/api/rewards/allocations":
      assertObservedRouteShape("rewards.allocations", authenticatedFixture.rewards.allocations);
      return {
        source: "synthetic-fixture",
        allocations: authenticatedFixture.rewards.allocations.map(({ id, type, description, taskKey, licenseId, createdAt, amountMicros, completedAt, availableAt }) => ({
          id,
          type,
          description,
          taskKey,
          licenseId: licenseId ?? null,
          createdAt,
          amountMicros: micros(amountMicros),
          completedAt: completedAt ?? null,
          availableAt: availableAt ?? null,
        })),
      };
    case "/api/rewards/withdrawals":
      assertObservedRouteShape("rewards.withdrawals", authenticatedFixture.rewards.withdrawals);
      return { source: "synthetic-fixture", withdrawals: fixtureWithdrawals() };
    case "/api/licenses":
      assertObservedRouteShape("licenses.groups", authenticatedFixture.licenses.groups);
      assertObservedRouteShape("licenses.list", authenticatedFixture.licenses.list);
      assertObservedRouteShape("licenses.ids", authenticatedFixture.licenses.ids);
      assertObservedRouteShape("licenses.activation-credits", authenticatedFixture.licenses.activationCredits);
      assertObservedRouteShape("licenses.activation-credit-transactions", authenticatedFixture.licenses.activationCreditTransactions);
      assertObservedRouteShape("licenses.ban-list", authenticatedFixture.licenses.banList);
      assertObservedRouteShape("licenses.uno-summary", authenticatedFixture.licenses.summary);
      return {
        source: "synthetic-fixture",
        summary: authenticatedFixture.licenses.summary[0] ?? null,
        groups: authenticatedFixture.licenses.groups.map((group) => ({ licenseCount: group.licenseCount })),
        // Keep one explicitly synthetic row available for local UI review.
        // Account, node, lease, and provider identifiers remain excluded from
        // the public fixture projection; the value below is only a test label.
        licenses: authenticatedFixture.licenses.list.map(({ id, alias, isBound, isLeased, flagged, attested }) => ({ id, alias, isBound, isLeased, flagged, attested, leaseTo: isLeased ? authenticatedFixture.licenses.leaseDetails.endAt : null })),
      };
    case "/api/licenses/pending-rewards": {
      assertObservedRouteShape("licenses.ids", authenticatedFixture.licenses.ids);
      assertObservedRouteShape("rewards.allocations", authenticatedFixture.rewards.allocations);
      const observedMs = Date.now();
      const pendingByLicense = {};
      const unlockAccumulators = new Map();
      let allocationCount = 0;
      for (const row of authenticatedFixture.rewards.allocations) {
        if (row.completedAt || !row.licenseId) continue;
        allocationCount += 1;
        pendingByLicense[row.licenseId] = String((BigInt(pendingByLicense[row.licenseId] ?? "0") + BigInt(row.amountMicros)).toString());
        const accumulator = unlockAccumulators.get(row.licenseId) ?? createPendingUnlockAccumulator();
        addPendingAllocation(accumulator, { amountMicros: row.amountMicros, availableAt: row.availableAt }, observedMs);
        unlockAccumulators.set(row.licenseId, accumulator);
      }
      return {
        source: "synthetic-fixture",
        coverage: "complete",
        allocationCount,
        pendingByLicense,
        // The fixture uses the same sanitized unlock projection as the live
        // route so a local review cannot show a field the live path never sends.
        pendingUnlocks: {
          observedAt: new Date(observedMs).toISOString(),
          byLicense: Object.fromEntries([...unlockAccumulators].map(([licenseId, accumulator]) => [licenseId, pendingUnlockEntry(accumulator)])),
        },
      };
    }
    case "/api/bridge":
      assertObservedRouteShape("bridge.transit-assets", authenticatedFixture.bridge.transitAssets);
      assertObservedRouteShape("bridge.quote", authenticatedFixture.bridge.quote);
      assertObservedRouteShape("bridge.requests", authenticatedFixture.bridge.requests);
      assertBridgeConfig(bridgeFixture);
      return {
        source: "synthetic-fixture",
        configuredChainCount: bridgeFixture.chains.length,
        chains: bridgeFixture.chains,
        transitAssetCount: authenticatedFixture.bridge.transitAssets.length,
        requestCount: authenticatedFixture.bridge.requests.length,
        quote: authenticatedFixture.bridge.quote,
        requests: normalizeBridgeRequests(authenticatedFixture.bridge.requests),
      };
    case "/api/account/status":
      assertObservedRouteShape("kyc.status", authenticatedFixture.kyc);
      assertObservedRouteShape("wallet.settings", authenticatedFixture.wallet);
      assertObservedRouteShape("messaging.conversations", authenticatedFixture.messaging);
      assertObservedRouteShape("messaging.opt-in", authenticatedFixture.messagingOptIn);
      return {
        source: "synthetic-fixture",
        kyc: normalizeKycStatus(authenticatedFixture.kyc),
        wallet: normalizeWalletSettings(authenticatedFixture.wallet),
        messaging: normalizeMessagingSummary(authenticatedFixture.messaging),
        optedIn: authenticatedFixture.messagingOptIn,
      };
    case "/api/statistics":
      assertObservedRouteShape("statistics.incentives-by-hour", authenticatedFixture.statistics.incentivesByHour);
      assertObservedRouteShape("statistics.withdrawals-summary", authenticatedFixture.statistics.withdrawalsSummary);
      assertObservedRouteShape("statistics.fleet-summary", authenticatedFixture.statistics.fleetSummary);
      assertObservedRouteShape("statistics.license-performance", authenticatedFixture.statistics.licensePerformance);
      assertObservedRouteShape("statistics.license-daily", authenticatedFixture.statistics.licenseDaily);
      return {
        source: "synthetic-fixture",
        fetchedAt: new Date().toISOString(),
        incentivesByHour: authenticatedFixture.statistics.incentivesByHour,
        withdrawalsSummary: authenticatedFixture.statistics.withdrawalsSummary,
        fleetSummary: authenticatedFixture.statistics.fleetSummary,
        licenseDaily: authenticatedFixture.statistics.licenseDaily,
        licensePerformance: authenticatedFixture.statistics.licensePerformance.map(({ leased, bound, flagged, uptime7d, ups24hMicros, ups7dMicros, ups30dMicros, upsAllMicros }) => ({ leased, bound, flagged, uptime7d, ups24hMicros, ups7dMicros, ups30dMicros, upsAllMicros })),
      };
    default:
      throw new Error("FIXTURE_ROUTE_NOT_AVAILABLE");
  }
}

function fixtureResponse(pathname, res, requestId, allowedOrigin, demoSessionEnabled = false) {
  const body = assertAppEnvelope(pathname, {
    version: 1,
    route: pathname,
    state: "ok",
    reason: pathname === "/api/session" && demoSessionEnabled ? "demo_session" : "synthetic_fixture",
    data: demoSessionEnabled ? demoFixtureData(pathname) : fixtureData(pathname, { demoSessionEnabled }),
    sources: fixtureSourceStatus(pathname),
  });
  json(res, 200, body, requestId, allowedOrigin);
}

const DEMO_BILLING_MESSAGE = "Billing isn't available in the demo. Sign in with your wallet to manage a plan.";

function demoBillingData(pathname) {
  if (pathname === BILLING_INVOICES_ROUTE) return { invoices: [], available: false };
  const plan = getPlanDefinition(DEFAULT_PLAN_ID);
  return {
    mode: "disabled",
    configured: false,
    liveBillingBlocked: false,
    currentPlan: {
      id: plan?.id ?? DEFAULT_PLAN_ID,
      label: plan?.label ?? "Free",
      recommendedFor: plan?.recommendedFor ?? null,
      monthlyAiRuns: plan?.limits.monthlyAiRuns ?? null,
      monthlyPrice: plan?.monthlyPrice ?? null,
    },
    subscription: { status: "not_configured", currentPeriodEnd: null, cancelAtPeriodEnd: false, customerLinked: false },
    availablePlans: [],
    checkoutAvailable: false,
    portalAvailable: false,
    portalUnavailableReason: null,
    invoiceHistoryAvailable: false,
    configurationMessage: DEMO_BILLING_MESSAGE,
    checkoutUnavailableReason: DEMO_BILLING_MESSAGE,
  };
}

function demoFixtureData(pathname) {
  const fixture = demoFixture;
  switch (pathname) {
    case "/api/session":
      return { source: "synthetic-fixture", authenticated: true, demo: true, walletAddress: DEMO_SESSION_WALLET_ADDRESS, chainId: DEMO_SESSION_CHAIN_ID, expiresAt: null };
    case "/api/dashboard/summary":
      return fixtureDashboardSummary(fixture);
    case "/api/rewards/allocations":
      assertObservedRouteShape("rewards.allocations", fixture.rewards.allocations);
      return { source: "synthetic-fixture", allocations: fixture.rewards.allocations.map(({ id, type, description, taskKey, licenseId, createdAt, amountMicros, completedAt, availableAt }) => ({ id, type, description, taskKey, licenseId: licenseId ?? null, createdAt, amountMicros: micros(amountMicros), completedAt: completedAt ?? null, availableAt: availableAt ?? null })) };
    case "/api/rewards/withdrawals":
      assertObservedRouteShape("rewards.withdrawals", fixture.rewards.withdrawals);
      return { source: "synthetic-fixture", withdrawals: fixtureWithdrawals(fixture) };
    case "/api/licenses":
      assertObservedRouteShape("licenses.groups", fixture.licenses.groups);
      assertObservedRouteShape("licenses.list", fixture.licenses.list);
      assertObservedRouteShape("licenses.ids", fixture.licenses.ids);
      assertObservedRouteShape("licenses.activation-credits", fixture.licenses.activationCredits);
      assertObservedRouteShape("licenses.activation-credit-transactions", fixture.licenses.activationCreditTransactions);
      assertObservedRouteShape("licenses.ban-list", fixture.licenses.banList);
      assertObservedRouteShape("licenses.uno-summary", fixture.licenses.summary);
      return {
        source: "synthetic-fixture",
        summary: fixture.licenses.summary[0] ?? null,
        groups: fixture.licenses.groups.map(group => ({ licenseCount: group.licenseCount })),
        licenses: fixture.licenses.list.map(({ id, alias, isBound, isLeased, flagged, attested, leaseTo }) => ({ id, alias, isBound, isLeased, flagged, attested, leaseTo: isLeased ? leaseTo : null })),
      };
    case "/api/licenses/pending-rewards": {
      assertObservedRouteShape("licenses.ids", fixture.licenses.ids);
      assertObservedRouteShape("rewards.allocations", fixture.rewards.allocations);
      const observedMs = Date.now();
      const pendingByLicense = {};
      const unlockAccumulators = new Map();
      let allocationCount = 0;
      for (const row of fixture.rewards.allocations) {
        if (row.completedAt || !row.licenseId) continue;
        allocationCount += 1;
        pendingByLicense[row.licenseId] = String((BigInt(pendingByLicense[row.licenseId] ?? "0") + BigInt(row.amountMicros)).toString());
        const accumulator = unlockAccumulators.get(row.licenseId) ?? createPendingUnlockAccumulator();
        addPendingAllocation(accumulator, { amountMicros: row.amountMicros, availableAt: row.availableAt }, observedMs);
        unlockAccumulators.set(row.licenseId, accumulator);
      }
      return { source: "synthetic-fixture", coverage: "complete", allocationCount, pendingByLicense, pendingUnlocks: { observedAt: new Date(observedMs).toISOString(), byLicense: Object.fromEntries([...unlockAccumulators].map(([licenseId, accumulator]) => [licenseId, pendingUnlockEntry(accumulator)])) } };
    }
    case "/api/bridge":
      assertObservedRouteShape("bridge.transit-assets", fixture.bridge.transitAssets);
      assertObservedRouteShape("bridge.quote", fixture.bridge.quote);
      assertObservedRouteShape("bridge.requests", fixture.bridge.requests);
      assertBridgeConfig(bridgeFixture);
      return { source: "synthetic-fixture", configuredChainCount: bridgeFixture.chains.length, chains: bridgeFixture.chains, transitAssetCount: fixture.bridge.transitAssets.length, requestCount: fixture.bridge.requests.length, quote: fixture.bridge.quote, requests: normalizeBridgeRequests(fixture.bridge.requests) };
    case "/api/account/status":
      assertObservedRouteShape("kyc.status", fixture.kyc);
      assertObservedRouteShape("wallet.settings", fixture.wallet);
      assertObservedRouteShape("messaging.conversations", fixture.messaging);
      assertObservedRouteShape("messaging.opt-in", fixture.messagingOptIn);
      return { source: "synthetic-fixture", kyc: normalizeKycStatus(fixture.kyc), wallet: normalizeWalletSettings(fixture.wallet), messaging: normalizeMessagingSummary(fixture.messaging), optedIn: fixture.messagingOptIn };
    case "/api/statistics":
      assertObservedRouteShape("statistics.incentives-by-hour", fixture.statistics.incentivesByHour);
      assertObservedRouteShape("statistics.withdrawals-summary", fixture.statistics.withdrawalsSummary);
      assertObservedRouteShape("statistics.fleet-summary", fixture.statistics.fleetSummary);
      assertObservedRouteShape("statistics.license-performance", fixture.statistics.licensePerformance);
      assertObservedRouteShape("statistics.license-daily", fixture.statistics.licenseDaily);
      return { source: "synthetic-fixture", fetchedAt: new Date().toISOString(), incentivesByHour: fixture.statistics.incentivesByHour, withdrawalsSummary: fixture.statistics.withdrawalsSummary, fleetSummary: fixture.statistics.fleetSummary, licenseDaily: fixture.statistics.licenseDaily, licensePerformance: fixture.statistics.licensePerformance.map(({ leased, bound, flagged, uptime7d, ups24hMicros, ups7dMicros, ups30dMicros, upsAllMicros, totalCount }) => ({ leased, bound, flagged, uptime7d, ups24hMicros, ups7dMicros, ups30dMicros, upsAllMicros, totalCount })) };
    default:
      return fixtureData(pathname, { demoSessionEnabled: false });
  }
}

async function demoDailyAllocationBatch(params, now = Date.now()) {
  const cursor = parseDailyAllocationsQuery(params);
  const asOfMs = cursor.mode === "cursor" ? parseInstant(cursor.asOf) : now;
  if (asOfMs === null) throw new ProviderError("DAILY_ALLOCATIONS_CURSOR_INVALID", 400);
  // The app's allocation read keeps pending rows without a completion time so
  // its pending-reward surface can classify them. The daily scan contract needs
  // the provider's completed day even when `availableAt` is still in the future;
  // this local projection supplies that same synthetic day without changing the
  // app-facing allocation response.
  const rows = demoFixture.rewards.allocations.map(row => row.completedAt === null ? { ...row, completedAt: row.createdAt } : row);
  const pageSize = 500;
  return (await readDailyAllocationBatch({
    readPage: async (offset, take) => rows.slice(offset, offset + Math.min(take, pageSize)),
    subjectScope: "synthetic-fixture:demo-fleet",
    cursor,
    now: () => now,
    probePageSize: pageSize,
    maxPages: 8,
    source: "synthetic-fixture",
    log: () => {},
  })).data;
}

function json(res, status, body, requestId, allowedOrigin) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.setHeader("x-request-id", requestId);
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("x-frame-options", "DENY");
  res.setHeader("content-security-policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  res.setHeader("permissions-policy", "camera=(), geolocation=(), microphone=()");
  if (res.__nodehubCrossOriginResourcePolicy !== "cross-origin") res.setHeader("cross-origin-resource-policy", "same-origin");
  res.setHeader("referrer-policy", "no-referrer");
  if (allowedOrigin) {
    res.setHeader("access-control-allow-origin", allowedOrigin);
    res.setHeader("vary", "Origin");
  }
  res.end(JSON.stringify({ ...body, requestId }));
}

function errorBody(code, message = code) {
  return { version: 1, error: { code, message } };
}

function billingAuditReason(error) {
  const code = error?.code;
  return typeof code === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(code)
    ? code
    : "BILLING_REQUEST_FAILED";
}

function boundedInteger(value, { fallback, min, max, errorCode }) {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) throw new Error(errorCode);
  return parsed;
}

export function configFromEnv(env) {
  const configuredOrigins = String(env.UNETWORK_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  const allowedOrigins = normalizeAllowedOrigins(configuredOrigins.length > 0 ? configuredOrigins : DEFAULT_ALLOWED_ORIGINS);
  const localEnvironment = env.NODE_ENV === undefined || env.NODE_ENV === "development";

  return {
    mode: ["fixture", "public", "live"].includes(env.BFF_MODE) ? env.BFF_MODE : "disabled",
    // Deployment intent only. It is never a substitute for provider
    // authentication, and it is never sufficient on its own: each approved
    // command also carries a source-controlled `liveAccepted` flag in its
    // registry, so this opt-in can only enable writes that were approved in
    // code.
    providerWritesOptedIn: env.UNETWORK_LIVE_MUTATIONS === "1",
    accountSettingsEnabled: env.NODEHUB_ACCOUNT_SETTINGS_ENABLED === "1",
    messagingLiveAccepted: LIVE_MESSAGING_COMMAND_IMPLEMENTED
      && localEnvironment
      && env.UNETWORK_LIVE_MESSAGING === "1"
      && allowedOrigins.every(isLoopbackOrigin),
    messagingIdempotencyAccepted: MESSAGING_IDEMPOTENCY_ACCEPTED,
    localAuthEnabled: env.NODE_ENV !== "production" && env.BFF_LOCAL_AUTH === "1",
    // Skips wallet sign-in entirely and returns a fixed, obviously-fake
    // authenticated session so the fixture-backed UI can be reviewed without
    // a wallet extension. Only takes effect when combined with BFF_MODE=fixture
    // (enforced again below) and is never available in production.
    demoSessionEnabled: localEnvironment
      && env.BFF_DEMO_SESSION === "1"
      && allowedOrigins.every(isLoopbackOrigin),
    // Production can expose the same read-only synthetic workspace behind an
    // HttpOnly, same-origin demo cookie. It is opt-in and HTTPS-only so a live
    // deployment never turns on the local fixture switch by accident.
    publicDemoEnabled: env.BFF_MODE === "live"
      && env.NODEHUB_PUBLIC_DEMO === "1"
      && allowedOrigins.every(origin => new URL(origin).protocol === "https:"),
    allowedOrigins,
    upstreamTimeoutMs: boundedInteger(env.UNETWORK_UPSTREAM_TIMEOUT_MS, {
      fallback: DEFAULT_UPSTREAM_TIMEOUT_MS,
      min: 100,
      max: MAX_UPSTREAM_TIMEOUT_MS,
      errorCode: "BFF_UPSTREAM_TIMEOUT_INVALID",
    }),
    maxResponseBytes: boundedInteger(env.UNETWORK_UPSTREAM_MAX_RESPONSE_BYTES, {
      fallback: DEFAULT_UPSTREAM_MAX_RESPONSE_BYTES,
      min: 1024,
      max: MAX_UPSTREAM_RESPONSE_BYTES,
      errorCode: "BFF_UPSTREAM_MAX_RESPONSE_BYTES_INVALID",
    }),
  };
}

function isLoopbackHost(hostname) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || hostname === "[::1]";
}

// No JEV origin has completed the source-controlled provider approval yet. Keep
// this set explicit so a future integration adds one exact origin rather than
// turning an environment URL into a credentialed SSRF primitive.
const APPROVED_JEV_ORIGINS = new Set();

/**
 * JEV is a server-side credentialed dependency. An exact source-controlled
 * origin must be approved before its bearer key can leave the process; this
 * rejects private-IP literals, IPv4-mapped IPv6, DNS aliases, and rebinding
 * targets without relying on a one-time DNS classification.
 */
export function safeTypesafeJevEndpoint(value) {
  if (typeof value !== "string" || !value.trim()) return undefined;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash || !APPROVED_JEV_ORIGINS.has(parsed.origin)) return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function isLoopbackOrigin(origin) {
  try {
    const parsed = new URL(origin);
    return ["http:", "https:"].includes(parsed.protocol) && isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

function isLoopbackRequest(req) {
  const host = req.headers.host;
  if (typeof host !== "string" || !host) return false;
  try {
    return isLoopbackHost(new URL(`http://${host}`).hostname);
  } catch {
    return false;
  }
}

async function readJsonBody(req, maxBytes) {
  const declaredLength = Number(req.headers["content-length"] ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new LocalAuthError("LOCAL_AUTH_BODY_TOO_LARGE", 413);
  }

  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buffer.byteLength;
    if (totalBytes > maxBytes) throw new LocalAuthError("LOCAL_AUTH_BODY_TOO_LARGE", 413);
    chunks.push(buffer);
  }
  if (chunks.length === 0) throw new LocalAuthError("LOCAL_AUTH_BODY_INVALID");

  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks, totalBytes).toString("utf8"));
  } catch {
    throw new LocalAuthError("LOCAL_AUTH_JSON_INVALID");
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new LocalAuthError("LOCAL_AUTH_BODY_INVALID");
  }
  return body;
}

/**
 * The billing webhook signs the exact bytes Stripe sent, so it cannot be read
 * through `readJsonBody`: re-serializing the parsed object would produce a
 * different MAC. This returns the raw text and leaves signature verification
 * to the billing boundary.
 */
async function readRawBody(req, maxBytes) {
  // The early check is an optimisation; the byte counter below is the
  // enforcement. A missing, duplicated or malformed header therefore skips the
  // early exit rather than being read as a length of zero.
  const declared = req.headers["content-length"];
  if (typeof declared === "string" && /^\d{1,15}$/.test(declared.trim()) && Number(declared.trim()) > maxBytes) {
    throw new ProviderError("BILLING_BODY_TOO_LARGE", 413);
  }
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buffer.byteLength;
    if (totalBytes > maxBytes) throw new ProviderError("BILLING_BODY_TOO_LARGE", 413);
    chunks.push(buffer);
  }
  if (chunks.length === 0) throw new ProviderError("BILLING_BODY_INVALID", 400);
  return Buffer.concat(chunks, totalBytes).toString("utf8");
}

export function normalizeAllowedOrigins(origins) {
  if (!Array.isArray(origins) || origins.length === 0) {
    throw new Error("BFF_ORIGIN_ALLOWLIST_INVALID");
  }

  const normalized = [];
  for (const origin of origins) {
    if (typeof origin !== "string" || origin === "*" || origin.trim() !== origin) {
      throw new Error("BFF_ORIGIN_ALLOWLIST_INVALID");
    }

    let parsed;
    try {
      parsed = new URL(origin);
    } catch {
      throw new Error("BFF_ORIGIN_ALLOWLIST_INVALID");
    }

    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== origin || parsed.username || parsed.password) {
      throw new Error("BFF_ORIGIN_ALLOWLIST_INVALID");
    }
    if (parsed.protocol === "http:" && !isLoopbackHost(parsed.hostname)) {
      throw new Error("BFF_ORIGIN_MUST_USE_HTTPS");
    }
    if (!normalized.includes(parsed.origin)) normalized.push(parsed.origin);
  }

  return Object.freeze(normalized);
}

/**
 * Record a tenant creation without editing the wallet-session broker.
 *
 * The broker builds the tenant itself — `provisionForIdentity` during the SIWE
 * exchange, `ensureSession` when a session was written before the tenant could be
 * — and neither call tells the caller whether anything was created. The response
 * certainly does not: an account that already existed and one that was just
 * provisioned look identical to the browser, which is the point. So the count is
 * observed around those two calls instead. Both are synchronous in every adapter,
 * so the difference is this request's own creation and not a concurrent one.
 */
function withProvisioningAudit(directory, auditLog) {
  return Object.freeze({
    ...directory,
    provisionForIdentity(identity) {
      const before = directory.size();
      const tenant = directory.provisionForIdentity(identity);
      if (directory.size() > before) {
        auditLog.record({ eventType: "account_created", accountId: tenant.accountId, metadata: { planId: tenant.plan } });
      }
      return tenant;
    },
    ensureSession(session) {
      const ensured = directory.ensureSession(session);
      if (ensured.changed) {
        auditLog.record({ eventType: "account_created", accountId: ensured.tenantId, metadata: { planId: ensured.tenant?.plan } });
      }
      return ensured;
    },
  });
}

/**
 * The tenant directory answers an access decision with 401, 402 or 429 — a
 * session that cannot resolve a tenant, a subscription that is not active, an
 * entitlement or usage limit — and a fault with 409, 500 or 503. Only the first
 * group is a denial worth recording: a concurrency conflict or a storage failure
 * is a different thing and must not be filed as an authorization event.
 */
function isAuthorizationDenial(error) {
  return error instanceof TenantDirectoryError && [401, 402, 429].includes(error.status);
}

export async function runGrokBroadcastThenInventory({
  grokBroadcastAutomation = null,
  licensePass = null,
  earlyMatch = null,
  scheduledTime = Date.now(),
} = {}) {
  let grokBroadcast;
  try {
    grokBroadcast = grokBroadcastAutomation
      ? await grokBroadcastAutomation.dispatchScheduledWork({ scheduledTime })
      : null;
  } catch (error) {
    const code = typeof error?.code === "string" && error.code ? error.code : "GROK_BROADCAST_SCHEDULE_FAILED";
    console.error(JSON.stringify({ event: "grok_broadcast_schedule_failed", code }));
    grokBroadcast = { error: code };
  }
  const step = async (name, fn) => {
    try { return await fn(); } catch (error) {
      const code = /^[A-Z0-9_:-]{1,96}$/.test(error?.code ?? "") ? error.code : "STEP_FAILED";
      console.error(JSON.stringify({ event: "automation_cron_step_failed", step: name, code }));
      return null;
    }
  };
  const licensePassInventory = await step("scheduledWalletInventoryRefresh", () => licensePass?.scheduledWalletInventoryRefresh?.() ?? null);
  const earlyMatchInventory = await step("earlyMatch", () => earlyMatch?.scheduledRefresh?.() ?? null);
  return { grokBroadcast, licensePassInventory, earlyMatchInventory };
}

// The cron route may run for 300 s. Steps cannot be cut off mid-way, so once this
// much of the run has passed no further budgeted step starts: the step in flight
// and the final storage flush still fit, instead of the whole run being killed
// at the limit.
export const AUTOMATION_CRON_STEP_BUDGET_MS = 180_000;
export const AUTOMATION_CRON_SLOT_MS = 15 * 60 * 1000;

export async function runAutomationScheduledSteps({ walletSessions, rewardAutomation, communityPlanner, licensePass, uloReplyAutomation, grokBroadcastAutomation, earlyMatch, scheduledTime = Date.now(), quarantineEnabled = false, now = Date.now, startedAt = now(), budgetMs = AUTOMATION_CRON_STEP_BUDGET_MS }) {
  const skipped = [];
  const outOfTime = () => now() - startedAt >= budgetMs;
  const run = async (name, fn, fallback = null) => {
    try { return await fn(); } catch (error) {
      const code = /^[A-Z0-9_:-]{1,96}$/.test(error?.code ?? "") ? error.code : "STEP_FAILED";
      console.error(JSON.stringify({ event: "automation_cron_step_failed", step: name, code }));
      return fallback;
    }
  };
  const step = async (name, fn, fallback = null) => {
    if (outOfTime()) { skipped.push(name); return fallback; }
    return run(name, fn, fallback);
  };
  // Proactive provider refresh through the same per-session D1 lease used
  // by interactive traffic. Keeps access tokens warm without racing.
  const providerRefresh = await step("sessionRefresh", () => walletSessions.refreshSessionsNearingExpiry?.() ?? { considered: 0, refreshed: 0, reconnect: 0, failed: 0 });
  const result = await step("dispatchDueWorkFromCron", () => rewardAutomation.dispatchDueWorkFromCron({ scheduledTime: scheduledTime }), {});
  // Restarting ready-lease chains (after their 360-hop handoff or a lost
  // delivery) is a few cheap writes and must not wait behind the budget.
  const readyLeasePickup = await run("readyLeasePickup", () => licensePass?.signalReadyLeaseChains?.() ?? null);
  // The later steps rotate with the 15-minute slot, so a step that is slow on
  // every tick cannot leave the same steps skipped on every tick.
  const out = { uloReply: null, grokBroadcast: null, licensePassInventory: null, earlyMatchInventory: null, quarantineReconcile: null };
  const units = [
    ["communityPlanner", async () => { await step("communityPlanner", () => communityPlanner.scheduled()); }],
    ...(quarantineEnabled ? [["quarantine", async () => { out.quarantineReconcile = await step("quarantine", () => licensePass.scheduledQuarantineReconcile(), { error: "LICENSE_PASS_QUARANTINE_UNAVAILABLE" }); }]] : []),
    ["uloReply", async () => { out.uloReply = await step("uloReply", () => uloReplyAutomation?.dispatchScheduledPoll({ scheduledTime: scheduledTime }) ?? null); }],
    ["grokBroadcast", async () => {
      if (outOfTime()) { skipped.push("grokBroadcast"); return; }
      try {
        out.grokBroadcast = grokBroadcastAutomation ? await grokBroadcastAutomation.dispatchScheduledWork({ scheduledTime }) : null;
      } catch (error) {
        const code = typeof error?.code === "string" && error.code ? error.code : "GROK_BROADCAST_SCHEDULE_FAILED";
        console.error(JSON.stringify({ event: "grok_broadcast_schedule_failed", code }));
        out.grokBroadcast = { error: code };
      }
    }],
    ["scheduledWalletInventoryRefresh", async () => { out.licensePassInventory = await step("scheduledWalletInventoryRefresh", () => licensePass?.scheduledWalletInventoryRefresh?.() ?? null); }],
    ["earlyMatch", async () => { out.earlyMatchInventory = await step("earlyMatch", () => earlyMatch?.scheduledRefresh?.() ?? null); }],
  ];
  const slot = Number.isFinite(scheduledTime) ? Math.floor(scheduledTime / AUTOMATION_CRON_SLOT_MS) : 0;
  const offset = ((slot % units.length) + units.length) % units.length;
  for (let index = 0; index < units.length; index += 1) await units[(offset + index) % units.length][1]();
  if (skipped.length) console.error(JSON.stringify({ event: "automation_cron_steps_skipped", reason: "TIME_BUDGET", steps: skipped, elapsedMs: Math.max(0, now() - startedAt) }));
  const { quarantineReconcile, ...rest } = out;
  return { ...result, ...rest, providerRefresh, ...(readyLeasePickup ? { readyLeasePickup } : {}), ...(quarantineReconcile ? { quarantineReconcile } : {}), ...(skipped.length ? { skippedSteps: skipped } : {}) };
}

export function createBffRequestHandler({ env = process.env, config = configFromEnv(env), upstreamFetch = globalThis.fetch, gatewayToken = null, stripeFetch = globalThis.fetch, bufferedResponse = false, now = Date.now } = {}) {
  const licensePassWritesFrozen = licensePassWritesFrozenFromEnv(env);
  // Checked before any store is constructed: with a D1 binding present, any
  // filesystem store configuration is an ambiguity rather than a preference
  // order. A Worker has no persistent filesystem, so a store left on the
  // filesystem would report success while writing nothing.
  if (d1DatabaseFromEnv(env)) assertNoFilesystemStores(env);
  const allowedOrigins = normalizeAllowedOrigins(config.allowedOrigins);
  const runtimeConfig = Object.freeze({
    ...config,
    localAuthEnabled: config.localAuthEnabled === true,
    // Second, independent gate: even a misconfigured config object cannot
    // enable the demo session outside fixture mode.
    demoSessionEnabled: config.demoSessionEnabled === true && config.mode === "fixture",
    // The isolated preview handler passes no production bindings and accepts
    // only synthetic reads. It never enables wallet sign-in or live mode.
    previewDemo: env.VERCEL_ENV === "preview" && config.mode === "fixture"
      && config.previewDemo === true && allowedOrigins.every(origin => origin.startsWith("https://")),
    publicDemoEnabled: config.publicDemoEnabled === true
      && config.mode === "live"
      && allowedOrigins.every(origin => new URL(origin).protocol === "https:"),
    allowedOrigins,
    upstreamTimeoutMs: boundedInteger(config.upstreamTimeoutMs, {
      fallback: DEFAULT_UPSTREAM_TIMEOUT_MS,
      min: 100,
      max: MAX_UPSTREAM_TIMEOUT_MS,
      errorCode: "BFF_UPSTREAM_TIMEOUT_INVALID",
    }),
    maxResponseBytes: boundedInteger(config.maxResponseBytes, {
      fallback: DEFAULT_UPSTREAM_MAX_RESPONSE_BYTES,
      min: 1024,
      max: MAX_UPSTREAM_RESPONSE_BYTES,
      errorCode: "BFF_UPSTREAM_MAX_RESPONSE_BYTES_INVALID",
    }),
    // A caller-supplied config object cannot bypass the deployment gate. Live
    // mutation mode is restricted to an explicit local opt-in and loopback
    // origin; production config is rejected separately by assertProductionConfig.
    providerWritesOptedIn: config.providerWritesOptedIn === true
      && env.UNETWORK_LIVE_MUTATIONS === "1"
      && env.NODE_ENV !== "production"
      && allowedOrigins.every(isLoopbackOrigin),
    // Separate, narrow rollout for the verified wallet-preference command.
    // This does not enable any of the existing loopback-only mutation paths.
    accountSettingsEnabled: config.mode === "live" && config.accountSettingsEnabled === true && env.NODEHUB_ACCOUNT_SETTINGS_ENABLED === "1",
    // A separately reviewed single-thread transport with durable at-most-once
    // claims. This never accepts provider idempotency or enables broadcasts,
    // automation sends, the general mutation registry or a memory-only host.
    hostedMessagingEnabled: HOSTED_MESSAGING_CONTRACT.implemented === true
      && config.mode === "live" && DURABLE_HOSTED_DEPLOYMENTS.has(env.NODEHUB_DEPLOYMENT)
      && env.NODEHUB_REVIEWED_MESSAGING === "1" && !!d1DatabaseFromEnv(env),
    messagingLiveAccepted: config.messagingLiveAccepted === true,
    // Idempotent provider sends are still a loopback-only test seam. Production
    // and external origins cannot turn it on through runtime configuration.
    messagingIdempotencyAccepted: config.messagingIdempotencyAccepted === true
      && env.NODE_ENV !== "production"
      && config.mode === "live"
      && config.messagingLiveAccepted === true
      && allowedOrigins.every(isLoopbackOrigin),
  });
  // Live integration is currently approved only for loopback development.
  // External hosting needs the remaining provider/security acceptance work.
  if (runtimeConfig.mode === "live" && (env.NODE_ENV === "production" || runtimeConfig.allowedOrigins.some(origin => !isLoopbackHost(new URL(origin).hostname)))) {
    assertProductionConfig(env, runtimeConfig);
  }
  const publicReadClient = createVerifiedReadClient({
    fetchImpl: upstreamFetch,
    routeContracts: VERIFIED_PUBLIC_READ_CLIENT_CONTRACTS,
    timeoutMs: runtimeConfig.upstreamTimeoutMs,
    maxResponseBytes: runtimeConfig.maxResponseBytes,
  });
  const localAuthBroker = createLocalAuthBroker({ allowedOrigins: runtimeConfig.allowedOrigins });
  const providerRequest = createProviderHttp({ fetchImpl: upstreamFetch, timeoutMs: runtimeConfig.upstreamTimeoutMs, maxBytes: runtimeConfig.maxResponseBytes });
  // Built first because the audit boundary is what records a provisioning that
  // happens inside the wallet-session broker below.
  const auditStore = auditStoreFromEnv(env);
  const auditLog = createAuditLog({ store: auditStore });
  const tenantDirectory = withProvisioningAudit(tenantDirectoryFromEnv(env), auditLog);
  // The request boundary authorizes through this object, so it is asserted here
  // too rather than relying on the broker's narrower check.
  assertTenantDirectory(tenantDirectory);
  const aiRunLedger = d1DatabaseFromEnv(env) ? createD1AiRunLedger({ db: d1DatabaseFromEnv(env) }) : null;
  const refreshTenantBillingForSession = async session => {
    const tenant = tenantDirectory.resolveSession(session);
    if (typeof tenantDirectory.refreshBillingState !== "function") return tenant;
    try {
      // A warm isolate may have hydrated before another isolate applied a
      // Stripe event. Flush this isolate's queued writes, then refresh the
      // billing-owned columns before choosing a displayed or enforced limit.
      await flushAuthStorage();
      return await tenantDirectory.refreshBillingState(tenant.accountId);
    } catch {
      throw new ProviderError("AI_RUN_ENTITLEMENT_REFRESH_FAILED", 503);
    }
  };
  const effectiveAiPlanForSession = async session => {
    const tenant = await refreshTenantBillingForSession(session);
    return { tenant, planId: effectivePlanId(tenant.plan, tenant.subscription.status) };
  };
  const aiRunLimitForPlan = (tenant, planId) => {
    const plan = getPlanDefinition(planId);
    const configuredLimit = plan?.limits?.monthlyAiRuns;
    if (Number.isSafeInteger(configuredLimit) && configuredLimit > 0) return configuredLimit;
    // Legacy owner pilot accounts remain accepted under their existing fixed
    // cumulative support allowance; new canonical plans use the monthly tier.
    if (planId === "pilot") return supportPilotForTenant(tenant.accountId).maxRuns;
    throw new ProviderError("AI_RUN_PLAN_LIMIT_UNAVAILABLE", 503);
  };
  const aiRunLimitForSession = async session => {
    const { tenant, planId } = await effectiveAiPlanForSession(session);
    return aiRunLimitForPlan(tenant, planId);
  };
  const supportRunTenantLimitForSession = async session => {
    const { tenant, planId } = await effectiveAiPlanForSession(session);
    return planId === "pilot" ? supportPilotForTenant(tenant.accountId).maxRuns : 100_000;
  };
  const supportRunDailyLimitForSession = async session => {
    const { tenant, planId } = await effectiveAiPlanForSession(session);
    if (planId === "pilot") {
      return boundedInteger(env.SUPPORT_ASSIST_MAX_DAILY_RUNS, {
        fallback: 10, min: 1, max: 10, errorCode: "SUPPORT_DAILY_LIMIT_INVALID",
      });
    }
    return aiRunLimitForPlan(tenant, planId);
  };
  const publicAiRunUsageForSession = async (session, limit) => {
    if (!aiRunLedger || !Number.isSafeInteger(limit) || limit < 1) return null;
    try {
      const tenant = tenantDirectory.resolveSession(session);
      const usage = await aiRunLedger.usage(tenant.accountId);
      const [year, month] = usage.utcMonth.split("-").map(Number);
      return Object.freeze({
        period: usage.utcMonth,
        used: usage.runs,
        limit,
        remaining: Math.max(0, limit - usage.runs),
        resetsAt: new Date(Date.UTC(year, month, 1)).toISOString(),
      });
    } catch {
      // A usage read must not make an otherwise valid authenticated session
      // unavailable. Generation independently fails closed if D1 is absent.
      return null;
    }
  };
  const createAiMeter = async ({ session, ...options } = {}) => {
    if (!aiRunLedger) throw new ProviderError("AI_RUN_LEDGER_UNAVAILABLE", 503);
    const tenant = tenantDirectory.resolveSession(session);
    return createMeteredAiRun({
      ...options,
      ledger: aiRunLedger,
      tenantId: tenant.accountId,
      maxRuns: await aiRunLimitForSession(session),
      onDenied: ({ purpose, reason }) => auditLog.record({
        eventType: "ai_run_denied",
        accountId: tenant.accountId,
        metadata: { purpose, reason },
      }),
      fetchImpl: upstreamFetch,
    });
  };
  const checkoutReservationStore = env.DB
    ? createD1StripeCheckoutReservationStore({ db: env.DB })
    : createMemoryStripeCheckoutReservationStore();
  const billingReconciliationLockStore = env.DB
    ? createD1BillingReconciliationLockStore({ db: env.DB })
    : createMemoryBillingReconciliationLockStore();
  const grokHmacReplayStore = env.DB
    ? createD1GrokHmacReplayStore({ db: env.DB })
    : createMemoryGrokHmacReplayStore();
  const grokLeaseExtendStore = env.DB
    ? createD1GrokLeaseExtendStore({ db: env.DB })
    : createMemoryGrokLeaseExtendStore();
  const stripeBilling = createStripeBilling({ env, tenantDirectory, stripeFetch, checkoutReservationStore });
  const sessionStore = walletSessionStoreFromEnv(env);
  const authSecurityStore = walletAuthSecurityStoreFromEnv(env);
  const earningHistoryStore = earningLicenseSnapshotStoreFromEnv(env);
  // Registered with the durable set only in the `cloudflare-workers` shape: the
  // in-memory store exposes no lifecycle to drive, so the Node profile is
  // unaffected.
  const fleetScanStore = fleetScanJobStoreFromEnv(env);
  // Only the Cloudflare profile has one; `null` leaves the directory's in-process
  // build exactly as it is on the Node profile.
  const licenseIndexStore = licenseIndexStoreFromEnv(env);
  // Support context, approved examples, and draft provenance follow the same
  // deployment boundary: D1 in Workers, an in-process store for local Node.
  const supportBrainStore = supportBrainStoreFromEnv(env);
  const messageScanStore = messageScanStoreFromEnv(env);
  const rewardReviewStore = rewardReviewStoreFromEnv(env);
  const uloReplyStore = uloReplyStoreFromEnv(env);
  const grokBroadcastStore = grokBroadcastStoreFromEnv(env);
  const dashboardLayoutStore = d1DatabaseFromEnv(env) ? createD1DashboardLayoutStore({ db: d1DatabaseFromEnv(env) }) : createDashboardLayoutStore();
  // Order matters: the tenant directory is flushed first so an account row
  // exists before any session references it. Every durable adapter is
  // registered here, and the registry only drives adapters that expose the
  // lifecycle, so the Node profile is unaffected.
  // The audit store is last and is the one adapter whose `flush()` cannot fail a
  // request; see `server/storage/d1-audit-store.mjs`.
  // Authentication must not wait for unrelated report/scan working sets or
  // their pending writes. Keep the same tenant-before-session commit order and
  // final session guards, using the very same adapters as the full boundary.
  const authStorage = createStorageRegistry([tenantDirectory, sessionStore, auditStore]);
  const workspaceStorage = createStorageRegistry([earningHistoryStore, fleetScanStore, licenseIndexStore, supportBrainStore, messageScanStore, rewardReviewStore, uloReplyStore, grokBroadcastStore, dashboardLayoutStore].filter(Boolean));
  const storage = {
    async hydrate() { await authStorage.hydrate(); await workspaceStorage.hydrate(); },
    async flush() { await flushAuthStorage(); await workspaceStorage.flush(); },
  };
  // Billing is test-only until an explicit source review accepts live launch.
  // The webhook secret verifies the exact raw request; the test-mode Stripe API
  // key then reconciles the subscription before any entitlement is changed.
  let flushBillingStorage = async () => {};
  const billingWebhook = createBillingWebhookBoundary({
    tenantDirectory,
    verifySignature: typeof env.STRIPE_WEBHOOK_SECRET === "string" && env.STRIPE_WEBHOOK_SECRET.length > 0
      ? createStripeSignatureVerifier({ secret: env.STRIPE_WEBHOOK_SECRET })
      : undefined,
    reconcileEvent: stripeBilling.receiveWebhook,
    reconcileLegacyLiveEvent: stripeBilling.reconcileLegacyLiveWebhook,
    expectedLivemode: false,
    // Keep existing live subscriptions synchronized only from Stripe's current
    // read-only API state; live Checkout/portal/invoice operations remain closed.
    legacyLiveCompatibility: stripeBilling.configuration.mode !== "test",
    reconciliationLockStore: billingReconciliationLockStore,
    refreshBillingState: typeof tenantDirectory.refreshBillingState === "function"
      ? async accountId => {
        await flushBillingStorage();
        return tenantDirectory.refreshBillingState(accountId);
      }
      : undefined,
    persistSubscriptionChanges: () => flushBillingStorage(),
  });
  // The trail is handed to the broker so a token rotation can be recorded by the
  // code path that owns it; the broker calls `record()`, which never throws.
  // Agent requests carry no cookie. Their context is an object this process
  // minted for one verified owner (server/agent/contexts.mjs); anything else,
  // including every browser request, reaches the broker unchanged.
  const agentConfig = agentConfigFromEnv(env);
  const agentContexts = createAgentContexts();
  const agentRequests = new WeakMap();
  const walletSessions = withAgentContexts(createWalletSessions({ request: providerRequest, origins: runtimeConfig.allowedOrigins, store: sessionStore, authSecurityStore, tenantDirectory, auditLog }), agentContexts);
  /**
   * A denial is audited with the capability and the directory's own code, and
   * with the account the session was bound to when it had one. Never the
   * session's tokens, signature or wallet: the reason a request was refused is
   * the security fact, and the credential that was presented is not.
   */
  function recordDenial(session, capability, error) {
    auditLog.record({
      eventType: "authorization_denied",
      accountId: session?.tenantId ?? null,
      metadata: { capability, reason: error?.code ?? "AUTHORIZATION_FAILED" },
    });
  }
  /**
   * `authorize` only ever throws an access decision — a session that cannot
   * resolve its tenant, an inactive subscription, a missing entitlement — so no
   * status filter is needed here; the filter exists for the metered path, where
   * the same call sits inside a larger operation.
   */
  function authorizeAccount(session, capability, quantity) {
    try {
      return tenantDirectory.authorize(session, capability, quantity);
    } catch (error) {
      recordDenial(session, capability, error);
      throw error;
    }
  }
  // Keep session inspection/logout usable when billing is inactive, while
  // enforcing access on every adapter, including messaging and command previews.
  const accountSessions = Object.freeze({
    ...walletSessions,
    async requireSession(context) {
      const session = await walletSessions.requireSession(context);
      authorizeAccount(session, "account.read");
      return session;
    },
  });
  const liveData = createLiveData({
    request: providerRequest,
    sessions: accountSessions,
    earningLicenseSnapshots: earningHistoryStore,
    // The scan is unchanged: same route, same answer, same error codes. Only the
    // store behind the job record is now a function of the deployment, and the
    // same service files the scan's start and completion as audit events.
    fleetScans: createFleetScanService({ store: fleetScanStore, auditLog }),
    // Likewise the directory: with no store it keeps its in-process build, and
    // with the D1 adapter the index is resumed across invocations and served
    // from the store while it is fresh.
    licenseIndexStore,
    // A Node live process has no Worker subrequest ceiling or durable index.
    // Allow its in-process directory to finish the observed 5,005-row account
    // at the provider's 100-row cap; Cloudflare keeps the bounded durable path.
    licenseDirectorySubrequestBudget: runtimeConfig.mode === "live" && licenseIndexStore === null ? 100 : undefined,
  });
  const accountSettings = createAccountSettings({ sessions: accountSessions, readWallet: liveData.readWalletSettings, request: providerRequest, enabled: runtimeConfig.accountSettingsEnabled === true && ACCOUNT_SETTINGS_COMMAND.liveAccepted === true, auditLog });
  const earlyMatchInventory = earlyMatchInventoryStoreFromEnv(env);
  const earlyMatch = createEarlyMatchIntegration({
    store: integrationTokenStoreFromEnv(env),
    inventoryStore: earlyMatchInventory,
    read: (session, source, pagination, extra) => liveData.readAuthenticatedSource(session, source, pagination, extra),
    requireTenantSession: accountSessions.requireTenantSession,
    origin: runtimeConfig.allowedOrigins[0] ?? "https://manage.unetworknodes.io",
  });
  const fixtureSession = Object.freeze({
    subjectId: "fixture-uno-user-1",
    walletAddress: DEMO_SESSION_WALLET_ADDRESS,
    chainId: DEMO_SESSION_CHAIN_ID,
    accessToken: "fixture-access-token",
  });
  const hasCurrentLiveSession = context => {
    try { walletSessions.currentSession(context); return true; }
    catch (error) { if (error.status === 401) return false; throw error; }
  };
  const isDemoSessionContext = (context) => runtimeConfig.mode === "fixture"
    || (runtimeConfig.publicDemoEnabled === true && typeof context?.origin === "string" && hasPublicDemoCookie(context.origin, context.cookieHeader) && !hasCurrentLiveSession(context));
  const isPublicDemoContext = (context) => runtimeConfig.publicDemoEnabled === true
    && typeof context?.origin === "string"
    && hasPublicDemoCookie(context.origin, context.cookieHeader) && !hasCurrentLiveSession(context);
  /**
   * The account-scoped license rows the pool and the activation readback are
   * judged against. `licenses.ids` is the read that carries the bound/leased
   * booleans `deriveLicenseLeaseState` projects, and it is taken directly rather
   * than through the cached directory so a readback after a write cannot be
   * answered by a row this isolate cached before that write.
   */
  async function liveLicensePassTargets(session, licenseIds, requestOptions) {
    return liveData.readLicensePassTargets(session, licenseIds, requestOptions);
  }
  const licensePassIssuingEnabled = licensePassIssuingEnabledFromEnv(env);
  const walletInventoryWrite = walletInventoryLicensePassWriteCommands({ env });
  const licensePassSettingsCommand = Object.freeze({
    ...LICENSE_PASS_SETTINGS_COMMAND,
    liveAccepted: cap1PilotIssuingEnabled(env) || walletInventoryWrite.gate.enabled === true,
  });
  const licensePassCreateCommand = Object.freeze({
    ...LICENSE_PASS_CREATE_LEASE_COMMAND,
    liveAccepted: cap1PilotIssuingEnabled(env) || walletInventoryWrite.gate.enabled === true,
  });
  // Legacy provider approval remains off. Wallet-inventory writes use the
  // reviewed constant plus deployment flags; cap-one keeps its separate profile.
  const licensePass = createLicensePass({
    store: licensePassStoreFromEnv(env),
    sendReadyQueue: typeof env.AUTOMATION_QUEUE?.send === 'function' ? message => env.AUTOMATION_QUEUE.send(message) : null,
    verifyReadyAdmission: demand => env.NODEHUB_LICENSE_PASS_OPERATOR_REVOKE_ENABLED === "1" ? verifyCCVAdmissionWithLead(demand, upstreamFetch) : verifyCCVAdmission(demand, upstreamFetch),
    verifyRevocation: demand => verifyCCVRevocation(demand, upstreamFetch),
    sessions: accountSessions,
    readOwnedLicenses: liveLicensePassTargets,
    readLicenseIdentities: liveData.readLicenseIdentities,
    readWalletInventory: liveData.readLicensePassInventory,
    readWalletPassOptions: liveData.readLicensePassWalletOptions,
    validateWalletSelection: liveData.validateLicensePassSelection,
    request: providerRequest,
    auditLog,
    env,
    origin: runtimeConfig.allowedOrigins[0],
    widgetScriptPath: LICENSE_PASS_WIDGET_ROOT_PATH,
    providerSessionForTenant: accountSessions.requireTenantSession,
    // License Pass ownership is pinned to the immutable tenant-directory
    // owner, not to a caller-supplied tenant or wallet field. The feature
    // compares both the authenticated session and every provider session to
    // this normalized source before it can inspect a pool target or write.
    resolveTenantOwner: async tenantId => {
      if (typeof tenantDirectory.loadTenant === "function" && !await tenantDirectory.loadTenant(tenantId)) throw new ProviderError("LICENSE_PASS_OWNER_IDENTITY_UNAVAILABLE", 503);
      const tenant = tenantDirectory.getTenant(tenantId);
      return { tenantId: tenant.accountId, subjectId: tenant.owner.subjectId, walletAddress: tenant.owner.walletAddress.toLowerCase() };
    },
    readLeaseCode: liveData.readLicensePassLease,
    readQuarantineLease: liveData.readQuarantineLease,
    readQuarantineListRow: liveData.readQuarantineListRow,
    readPublishedInventory: tenantId => earlyMatchInventory.readPublishedPassCandidates(tenantId),
    // D1 claims join the published snapshot instead of loading every unleased
    // id into the Worker. The memory profile has no shared table to join, so
    // it keeps the id list.
    readPublishedInventoryGeneration: earlyMatchInventory.kind === "d1"
      ? tenantId => earlyMatchInventory.readPublishedPassGeneration(tenantId)
      : null,
    writeGate: ({ env: gateEnv, scalable = false } = {}) => (scalable
      ? walletInventoryLicensePassWriteGate({ env: gateEnv ?? env })
      : licensePassWriteGate({ approved: cap1PilotIssuingEnabled(gateEnv ?? env), env: gateEnv ?? env })),
    settingsCommand: licensePassSettingsCommand,
    command: licensePassCreateCommand,
  });
  // The fixture instance keeps its own in-memory store and synthetic session,
  // so a fixture review cannot read or change a real pool. The dashboard demo
  // uses this same safe pool for the public widget contract; its large
  // inventory remains isolated to the read-only demo directory above.
  // Wallet defaults and inventory are synthetic too: this instance has no
  // provider request and must not call Unetwork or a real tenant store.
  const DEMO_LICENSE_PASS_WALLET_SETTINGS = Object.freeze({
    licenseLeaseDefaultSharePercentage: 50,
    licenseLeaseDefaultDurationMonths: 2,
    licenseLeaseDefaultMinUptimePercentage: 30,
    licenseMarketplaceOn: false,
  });
  const DEMO_LICENSE_PASS_GROUP = Object.freeze({
    id: "demo-group-synthetic",
    name: "Demo inventory",
    licenseIds: Object.freeze(["demo-synthetic-license-1", "demo-synthetic-license-2"]),
  });
  const fixtureLicensePassOwner = Object.freeze({
    subjectId: fixtureSession.subjectId,
    walletAddress: fixtureSession.walletAddress.toLowerCase(),
  });
  const fixtureDemoTokens = new Map();
  let fixtureDemoTokenSerial = 0;
  function createDemoLicensePassToken() {
    fixtureDemoTokenSerial += 1;
    return `demo-fake-not-a-real-secret-${fixtureDemoTokenSerial.toString(36).padStart(4, "0")}`;
  }
  function rememberFixtureDemoToken(result) {
    const token = result?.data?.token;
    const widgetId = result?.data?.widget?.widgetId;
    if (typeof token === "string" && token.startsWith("demo-fake-not-a-real-secret-") && typeof widgetId === "string") fixtureDemoTokens.set(widgetId, token);
    return result;
  }
  function revealFixtureDemoToken(result) {
    const widgetId = result?.data?.widget?.widgetId;
    const token = typeof widgetId === "string" ? fixtureDemoTokens.get(widgetId) : undefined;
    if (!token || !result?.data || typeof result.data.token === "string") return result;
    return { ...result, data: { ...result.data, token } };
  }
  function presentFixtureLicensePass(result) {
    return revealFixtureDemoToken(rememberFixtureDemoToken(result));
  }
  async function readFixtureWalletPassOptions() {
    return {
      owner: { ...fixtureLicensePassOwner },
      groups: [{ ...DEMO_LICENSE_PASS_GROUP, licenseIds: [...DEMO_LICENSE_PASS_GROUP.licenseIds] }],
      walletSettings: { ...DEMO_LICENSE_PASS_WALLET_SETTINGS },
    };
  }
  async function readFixtureWalletInventory() {
    const licenses = DEMO_LICENSE_PASS_GROUP.licenseIds.map((id, index) => ({
      id,
      alias: `Synthetic demo license ${index + 1}`,
      isBound: false,
      isLeased: false,
      flagged: false,
      inTransit: false,
      ownerWalletAddress: fixtureLicensePassOwner.walletAddress,
    }));
    return {
      owner: { ...fixtureLicensePassOwner },
      groups: [{ ...DEMO_LICENSE_PASS_GROUP, licenseIds: [...DEMO_LICENSE_PASS_GROUP.licenseIds] }],
      walletSettings: { ...DEMO_LICENSE_PASS_WALLET_SETTINGS },
      snapshot: {
        state: "ready",
        licenses,
        coverage: {
          state: "complete",
          indexing: false,
          detailsComplete: true,
          indexedCount: licenses.length,
          providerTotal: licenses.length,
          indexedAt: new Date().toISOString(),
        },
      },
    };
  }
  const fixtureLicensePassStore = createInMemoryLicensePassStore();
  const fixtureLicensePass = createLicensePass({
    store: fixtureLicensePassStore,
    sessions: Object.freeze({ requireSession: async () => Object.freeze({ ...fixtureSession, tenantId: FIXTURE_LICENSE_PASS_TENANT_ID }) }),
    readOwnedLicenses: async (_session, licenseIds) => fixtureLicensePassTargets(licenseIds, authenticatedFixture),
    readWalletPassOptions: readFixtureWalletPassOptions,
    readWalletInventory: readFixtureWalletInventory,
    request: null,
    auditLog,
    env,
    origin: runtimeConfig.allowedOrigins[0],
    widgetScriptPath: LICENSE_PASS_WIDGET_ROOT_PATH,
    providerSessionForTenant: async () => fixtureSession,
    resolveTenantOwner: async tenantId => tenantId === FIXTURE_LICENSE_PASS_TENANT_ID
      ? { tenantId, subjectId: fixtureSession.subjectId, walletAddress: fixtureSession.walletAddress.toLowerCase() }
      : null,
    readLeaseCode: async () => null,
    readPublishedInventory: async () => ({ generation: 1, licenseIds: [...DEMO_LICENSE_PASS_GROUP.licenseIds] }),
    createToken: createDemoLicensePassToken,
  });
  // Served, not generated per request: the script is a constant, and rebuilding
  // it for every embed fetch would make the response size part of the request
  // path for no reason.
  const licensePassEmbedScript = licensePassWidgetScript();
  const createFixtureLicenseDirectory = (fixture) => createLicenseDirectory({
    readPage: async (_session, { offset, pageSize }) => fixture.licenses.list.slice(offset, offset + pageSize).map(row => ({ ...row, totalCount: fixture.licenses.list.length })),
    readMembership: async () => fixture.licenses.ids,
    readGroups: async () => fixture.licenses.groups,
    projectLicense: fixtureDirectoryLicense,
  });
  const fixtureLicenseDirectory = createFixtureLicenseDirectory(authenticatedFixture);
  const demoLicenseDirectory = createFixtureLicenseDirectory(demoFixture);
  const createFixtureMessageAssist = (fixture) => createMessageAssist({
    sessions: { requireSession: async () => fixtureSession },
    readOwnedMessagingTarget: async (_session, selection) => fixtureMessagingTarget(selection, fixture),
    readOwnedMessagingPage: async (_session, page) => {
      if (page !== 1) throw new ProviderError("MESSAGE_ASSIST_PAGE_UNAVAILABLE", 404);
      return { licenses: fixture.licenses.list.map(({ id, alias, isBound, isLeased, flagged }) => ({ id, alias, isBound, isLeased, flagged })) };
    },
    readMessagingConversation: async (_session, target) => fixtureMessagingTarget({ licenseId: target.licenseId, page: 1 }, fixture).conversationRecord,
    source: "synthetic-fixture",
  });
  const fixtureMessageAssist = createFixtureMessageAssist(authenticatedFixture);
  const demoMessageAssist = createFixtureMessageAssist(demoFixture);
  // Both gates must hold for a live alias rename: the registry approval and the
  // deployment opt-in. The `&&` keeps either one alone inert.
  const aliasCommands = createAliasCommands({ request: providerRequest, sessions: accountSessions, readOwnedLicense: liveData.readOwnedLicense, invalidateLicenseDirectory: liveData.invalidateLicenseDirectory, commandContract: { ...ALIAS_COMMAND_CONTRACT, liveAccepted: ALIAS_COMMAND_CONTRACT.liveAccepted === true && runtimeConfig.providerWritesOptedIn === true } });
  // The selection action surface. Evaluate only reads the provider's holder
  // check; the group commands read the account's groups and keep the membership
  // write behind their own source-controlled gate.
  const licenseEvaluator = createLicenseEvaluator({ request: providerRequest, sessions: accountSessions, readOwnedLicense: liveData.readOwnedLicenseActionFacts });
  const licenseGroupCommands = createLicenseGroupCommands({ request: providerRequest, sessions: accountSessions, readOwnedLicense: liveData.readOwnedLicenseActionFacts });
  const leaseActionPreviews = createLeaseActionPreviews({
    sessions: accountSessions,
    request: providerRequest,
    extensionStore: leaseExtensionStoreFromEnv(env),
    // Extend, settings, and the other lease commands stay on the loopback gate.
    // End-lease is the one production action: the deployment flag, the tenant
    // owner wallet, a preview id, and the typed acknowledgement all have to hold.
    liveAccepted: runtimeConfig.providerWritesOptedIn,
    settingsDefaultsLabel: env.NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED === "1",
    endLeaseLiveAccepted: env.UNETWORK_LIVE_MUTATIONS === "1",
    assertTenantOwner: session => {
      const tenant = tenantDirectory.resolveSession(session);
      if (tenant.accountId !== session.tenantId || tenant.owner.subjectId !== session.subjectId || tenant.owner.walletAddress !== String(session.walletAddress ?? "").toLowerCase()) {
        throw new ProviderError("LEASE_OWNER_REQUIRED", 403);
      }
    },
    readManagement: (context, selection) => liveData.load(LICENSE_MANAGEMENT_ROUTE, context, new URLSearchParams({ licenseId: selection.licenseId, page: String(selection.page) })),
    onLeaseEnded: async ({ session, licenseId, row }) => {
      const tenantId = session?.tenantId;
      if (typeof tenantId !== "string") return;
      const store = licensePassStoreFromEnv(env);
      let quantity = 0;
      if (store && typeof store.listPool === "function" && typeof store.markPoolOccupancy === "function") {
        try {
          const pool = await store.listPool(tenantId, { limit: 10000 });
          const entry = Array.isArray(pool) ? pool.find(item => item?.licenseId === licenseId) : null;
          const release = endedLeasePoolRelease({
            row: {
              id: licenseId,
              isBound: row?.isBound,
              isLeased: row?.isLeased,
              leaseTo: row?.lease?.endAt ?? null,
              leaseState: row?.leaseState ?? null,
              leaseUserId: row?.leaseUserId ?? null,
              nodeId: row?.nodeId ?? null,
              revoked: row?.revoked === true,
            },
            entry,
          });
          if (release) {
            const marked = await store.markPoolOccupancy({
              tenantId,
              widgetId: release.widgetId,
              updatedAt: new Date().toISOString(),
              availableLicenseIds: [release.licenseId],
            });
            if (marked === true) quantity = 1;
          }
        } catch { /* The provider result stands. The pool audit can mark the row later. */ }
      }
      auditLog.record({ eventType: "lease_revoke_verified", accountId: tenantId, metadata: { state: "verified", quantity } });
    },
  });
  const communityAccess = communityReviewAccess(env);
  const communityReviewEnabled = communityAccess.enabled;
  const licenseMessaging = (runtimeConfig.hostedMessagingEnabled ? createDurableLicenseMessaging : createLicenseMessaging)({
    ...(runtimeConfig.hostedMessagingEnabled ? { outbox: createD1MessagingOutbox({ db: d1DatabaseFromEnv(env), storageKey: requireStorageKey(env) }), sessionProof: session => walletSessions.tenantSessionProof(session.tenantId,session) } : {}),
    authorizeDraftDelivery: input => authorizeSupportDelivery(input),
    ...(communityReviewEnabled ? { onContactClaim: (session, target) => communityAccess.allows(session) ? broadcastCommunity.recordContact(session, target) : undefined } : {}),
    sessions: accountSessions,
    request: providerRequest,
    liveAccepted: runtimeConfig.messagingLiveAccepted,
    idempotencyAccepted: runtimeConfig.messagingIdempotencyAccepted,
    readOwnedMessagingTarget: liveData.readOwnedMessagingTarget,
    readMessagingConversation: liveData.readMessagingConversation,
  });
  const tenantMessagingFactory = (sessionsAdapter) => (runtimeConfig.hostedMessagingEnabled ? createDurableLicenseMessaging : createLicenseMessaging)({
    ...(runtimeConfig.hostedMessagingEnabled ? { outbox: createD1MessagingOutbox({ db: d1DatabaseFromEnv(env), storageKey: requireStorageKey(env) }), sessionProof: session => walletSessions.tenantSessionProof(session.tenantId, session) } : {}),
    authorizeDraftDelivery: input => authorizeSupportDelivery(input),
    ...(communityReviewEnabled ? { onContactClaim: (session, target) => communityAccess.allows(session) ? broadcastCommunity.recordContact(session, target) : undefined } : {}),
    sessions: sessionsAdapter,
    request: providerRequest,
    liveAccepted: runtimeConfig.messagingLiveAccepted,
    idempotencyAccepted: runtimeConfig.messagingIdempotencyAccepted,
    readOwnedMessagingTarget: liveData.readOwnedMessagingTarget,
    readMessagingConversation: liveData.readMessagingConversation,
  });
  // Dashboard confirm and Grok send both call messaging_mass_message_send.
  // Single-conversation replies keep messaging_send_message.
  const messagingBroadcast = createMessagingBroadcast({
    sessions: accountSessions,
    readMessagingOptIn: liveData.readMessagingOptIn,
    readLicenseIdentities: liveData.readLicenseIdentities,
    readMessagingEligibility: liveData.readMessagingEligibility,
    readMassMessageRecipients: liveData.readMassMessageRecipients,
    request: providerRequest,
  });
  const communityStore = communityReviewEnabled ? createD1BroadcastCommunityStore({ db: env.DB, storageKey: requireStorageKey(env) }) : null;
  const assertCommunityOwner = session => {
    authorizeAccount(session, 'account.read');
    const tenant = tenantDirectory.resolveSession(session);
    if (tenant.owner.subjectId !== session.subjectId || tenant.owner.walletAddress !== session.walletAddress.toLowerCase()) throw new ProviderError('COMMUNITY_OWNER_REQUIRED', 403);
    if (communityReviewEnabled && !communityAccess.allows(session)) throw new ProviderError('COMMUNITY_REVIEW_UNAVAILABLE', 403);
  };
  const assertTenantOwner = session => {
    authorizeAccount(session, "account.read");
    const tenant = tenantDirectory.resolveSession(session);
    if (tenant.owner.subjectId !== session.subjectId || tenant.owner.walletAddress !== String(session.walletAddress ?? "").toLowerCase()) {
      throw new ProviderError("ACCOUNT_OWNER_REQUIRED", 403);
    }
    return tenant;
  };
  const createFixtureMessagingBroadcast = (fixture) => createMessagingBroadcast({
    sessions: { requireSession: async () => fixtureSession },
    readMessagingOptIn: async () => fixture.messagingOptIn,
    readLicenseIdentities: async () => fixture.licenses.ids,
    readMessagingEligibility: async () => fixture.messagingDetail.eligibility,
  });
  const fixtureMessagingBroadcast = createFixtureMessagingBroadcast(authenticatedFixture);
  // TypeSafe/Jev has no reviewed per-run price and accepts no customer-owned
  // credential, so it is intentionally unavailable on paid customer paths.
  // Deterministic policy checks remain active; an unpriced judge cannot make a
  // provider request outside the per-tenant AI ledger.
  const supportDecisionLayer = createSupportDecisionLayer();
  const supportBrain = createSupportBrain({
    store: supportBrainStore,
    decisionLayer: supportDecisionLayer,
    policyPack: supportReplyPolicyPackWithExtra(),
  });
  // External judges are a separate data destination. Luna's approval gates
  // authorize only its selected provider, so retain deterministic checks and
  // human review without forwarding customer context to a configured Jev.
  const supportRunDecisionLayer = createSupportDecisionLayer();
  const supportAssistTenant = typeof env.SUPPORT_ASSIST_TENANT_ID === "string" ? env.SUPPORT_ASSIST_TENANT_ID : null;
  const selfServiceLuna = env.SUPPORT_ASSIST_SELF_SERVICE === "1";
  const assertLunaOwner = session => {
    authorizeAccount(session, "account.read");
    const tenant = tenantDirectory.resolveSession(session);
    if (tenant.owner.subjectId !== session.subjectId || tenant.owner.walletAddress !== session.walletAddress.toLowerCase()) throw new ProviderError("LUNA_OWNER_REQUIRED", 403);
  };
  const lunaSettings = createLunaSettings({
    now,
    store: selfServiceLuna && env.DB ? createD1SupportAISettingsStore({ db: env.DB, storageKey: requireStorageKey(env) }) : null,
    fetchImpl: upstreamFetch,
    assertOwner: assertLunaOwner,
  });
  const draftGatewayConfig = gatewayDraftConfigFromEnv(env);
  const draftSettings = createDraftSettings({ config: draftGatewayConfig, token: gatewayToken, lunaSettings, assertOwner: assertLunaOwner });
  // A listed gateway account, or any account under self-service Luna, drafts
  // under settings that are checked again at each step.
  const settingsBacked = session => selfServiceLuna || draftSettings.usesGateway(session);
  const knowledgeStore = env.DB ? createD1KnowledgeStore({ db: env.DB, storageKey: requireStorageKey(env) }) : null;
  const guideStore = env.DB ? createD1GuideStore({db:env.DB,storageKey:requireStorageKey(env)}) : null;
  // Cloudflare stays text-only even if the rollout variable is omitted.
  // Restoring binary imports requires an explicit, reviewed opt-out.
  const knowledgeTextOnly = env.SUPPORT_KNOWLEDGE_TEXT_ONLY === "1" ||
    (DURABLE_HOSTED_DEPLOYMENTS.has(env.NODEHUB_DEPLOYMENT) && env.SUPPORT_KNOWLEDGE_TEXT_ONLY !== "0");
  let lunaGuides;
  const googleOCR = !knowledgeTextOnly && env.SUPPORT_KNOWLEDGE_OCR_PROVIDER && env.SUPPORT_KNOWLEDGE_OCR_PROVIDER !== 'openai' ? createGoogleVision({env,fetchImpl:upstreamFetch,now}) : null;
  const googleEnabled = Boolean(googleOCR && selfServiceLuna && env.SUPPORT_GOOGLE_VISION_APPROVED === '1');
  const lunaKnowledge = createKnowledgeService({
    textOnly: knowledgeTextOnly,
    guideManifest: (session,body)=>lunaGuides.manifest(session,body),
    readGuidePolicies: (session,refs)=>lunaGuides.policies(session,refs),
    ocrProfile:googleOCR?.profile,
    authorizeImport: googleOCR ? (session,body)=>googleOCR.authorize(session,body) : (session,body)=>{if(body.ocrProvider && body.ocrProvider!=='openai')throw new ProviderError('KNOWLEDGE_PROVIDER_CHANGED',409);return lunaSettings.runtime(session);},
    imageEnabled: !knowledgeTextOnly && (googleOCR ? googleEnabled : selfServiceLuna && env.SUPPORT_KNOWLEDGE_IMAGE_APPROVED === '1'),
    extract: googleOCR ? (googleEnabled ? googleOCR.extract : null) : selfServiceLuna && env.SUPPORT_KNOWLEDGE_IMAGE_APPROVED === '1' ? createKnowledgeExtractor({settings:lunaSettings,fetchImpl:upstreamFetch,createAiMeter,now}) : null,
    retentionDays: boundedInteger(env.SUPPORT_KNOWLEDGE_RETENTION_DAYS, { fallback: 7, min: 1, max: 30, errorCode: 'KNOWLEDGE_RETENTION_INVALID' }),
    store: knowledgeStore,
    assertOwner: session => {
      authorizeAccount(session, 'account.read');
      const tenant = tenantDirectory.resolveSession(session);
      if (tenant.owner.subjectId !== session.subjectId || tenant.owner.walletAddress !== session.walletAddress.toLowerCase()) throw new ProviderError('LUNA_OWNER_REQUIRED', 403);
    },
  });
  lunaGuides=createGuideService({textOnly:knowledgeTextOnly,store:guideStore,knowledgeSnapshot:session=>lunaKnowledge.snapshot(session),
    ocrProfile:googleOCR?.profile,
    retentionDays:boundedInteger(env.SUPPORT_KNOWLEDGE_RETENTION_DAYS,{fallback:7,min:1,max:30,errorCode:'KNOWLEDGE_RETENTION_INVALID'}),
    assertOwner:session=>{authorizeAccount(session,'account.read');const tenant=tenantDirectory.resolveSession(session);if(tenant.owner.subjectId!==session.subjectId||tenant.owner.walletAddress!==session.walletAddress.toLowerCase())throw new ProviderError('LUNA_OWNER_REQUIRED',403);},
    authorizeVisual:googleOCR ? async(session,body)=>{if(!googleEnabled)throw new ProviderError('GUIDE_VISUAL_APPROVAL_REQUIRED',403);return googleOCR.authorize(session,body);} : async(session,body)=>{if(body.ocrProvider && body.ocrProvider!=='openai')throw new ProviderError('KNOWLEDGE_PROVIDER_CHANGED',409);if(!selfServiceLuna||env.SUPPORT_KNOWLEDGE_IMAGE_APPROVED!=='1'||env.SUPPORT_KNOWLEDGE_GUIDE_APPROVED!=='1')throw new ProviderError('GUIDE_VISUAL_APPROVAL_REQUIRED',403);return lunaSettings.runtime(session);},
    extract:googleOCR ? (googleEnabled ? googleOCR.extract : null) : selfServiceLuna&&env.SUPPORT_KNOWLEDGE_IMAGE_APPROVED==='1'&&env.SUPPORT_KNOWLEDGE_GUIDE_APPROVED==='1'?createKnowledgeExtractor({settings:lunaSettings,fetchImpl:upstreamFetch,createAiMeter,now}):null,
  });
  const broadcastCommunity = createBroadcastCommunity({
    store: communityStore,
    knowledge: createCommunityKnowledge({ service: lunaKnowledge, retrieve: retrieveKnowledge }),
    defaultEnabledTenantId: env.NODEHUB_COMMUNITY_DEFAULT_TENANT_ID ?? null,
    killSwitch: env.NODEHUB_COMMUNITY_KILL_SWITCH === '1',
    assertOwner: assertCommunityOwner,
    audience: (context, cursor) => messagingBroadcast.communityAudience(context, cursor),
    loadTarget: liveData.readOwnedMessagingTarget,
    loadConversation: liveData.readMessagingConversation,
    loadSupportState: async (session, target, participant) => {
      const contexts = await supportBrainStore.listContexts(session.tenantId);
      return contexts.some(c => (c.participantIdentity === participant || c.conversationId === target.conversationId)
        && (c.unresolvedIssue || c.durableSummary?.unresolvedIssue || c.supportTicketNumber || !['none', 'not_detected', 'resolved', undefined, null].includes(c.durableSummary?.escalationStatus)));
    },
  });
  const communityExecutor=communityProductionExecutor(env);
  const communityDelivery = createCommunityDelivery({
    store:communityStore,community:broadcastCommunity,
    outbox:communityReviewEnabled?createD1MessagingOutbox({db:env.DB,storageKey:requireStorageKey(env)}):null,
    accepted:communityReviewEnabled && (COMMUNITY_DELIVERY_ACCEPTED || communityExecutor.enabled),executor:communityExecutor,
    assertOwner:assertCommunityOwner,requireTenantSession:walletSessions.requireTenantSession,assertTenantSession:walletSessions.assertCurrentTenantSession,
    sessionProof:session=>walletSessions.tenantSessionProof(session.tenantId,session),
    readOwnedMessagingTarget:liveData.readOwnedMessagingTarget,readMessagingConversation:liveData.readMessagingConversation,request:providerRequest,
    sendQueue:typeof env.AUTOMATION_QUEUE?.send==='function'?message=>env.AUTOMATION_QUEUE.send(message):null,
  });
  const supportAssistEnabled = async session => settingsBacked(session) ? draftSettings.enabled(session)
    : env.SUPPORT_ASSIST_ENABLED === "1" && supportAssistTenant === (session.tenantId ?? session.subjectId);
  const supportConsent = env.SUPPORT_ASSIST_DATA_CONSENT === "approved";
  const supportBudgetApproved = env.SUPPORT_ASSIST_BUDGET_APPROVED === "1";
  // Each native run rebuilds its authoritative window and discards intermediate
  // context/drafts afterwards. Only encrypted support_runs carry durable native
  // review state, never plaintext copies in the legacy brain tables.
  const ephemeralRunBrain = options => ({ prepare: input => createSupportBrain(options).prepare(input) });
  const supportRunBrain = { async prepare(input, { session, assertSession = () => {} } = {}) {
    const settings = settingsBacked(session) ? await draftSettings.runtime(session) : null;
    const gateway = settings?.gateway ?? null;
    const pricingCheckedAt = now();
    const pricingClock = () => pricingCheckedAt;
    const platformPricingCurrent = lunaRatesCurrent(pricingClock);
    const knowledgeSnapshot = await lunaKnowledge.snapshot(session);
    const current = async () => {
      assertSession();
      // A saved replacement, disable or deletion invalidates an in-flight run.
      if (settings) await draftSettings.runtime(session, settings.revision);
      await lunaKnowledge.assertSnapshot(session, knowledgeSnapshot);
      assertSession();
    };
    // A gateway account never falls back to a deployment key.
    const apiKey = gateway ? null : settings?.apiKey ?? (platformSupportFundingAvailable({ consent: supportConsent, budgetApproved: supportBudgetApproved, apiKey: env.OPENAI_API_KEY, now: pricingClock }) ? env.OPENAI_API_KEY : null);
    const fundingMode = settings?.apiKey ? "byok" : "platform";
    const assertPlatformPricingCurrent = () => {
      // Recheck the live clock at each provider edge; do not reuse the prepare-start snapshot.
      if (fundingMode === "platform" && !gateway && !lunaRatesCurrent(now)) throw Object.assign(new Error("MODEL_PRICING_REVIEW_REQUIRED"), { code: "MODEL_PRICING_REVIEW_REQUIRED" });
    };
    const beforeProviderFetch = async () => {
      // Meter dispatch awaits D1, so repeat caller-controlled BYOK revocation,
      // knowledge revision, and platform-price checks at the final egress edge.
      await current();
      assertPlatformPricingCurrent();
    };
    const meter = apiKey || gateway ? await createAiMeter({
      session,
      purpose: "support_run",
      idempotencyKey: input.aiRunIdempotencyKey ?? randomUUID(),
      fundingMode,
      ...(gateway ? { providerOrigin: GATEWAY_ORIGIN } : {}),
      beforeFetch: beforeProviderFetch,
    }) : null;
    const guardedFetch = async (...args) => {
      await current();
      assertPlatformPricingCurrent();
      return meter ? meter.fetchImpl(...args) : upstreamFetch(...args);
    };
    const relevantPolicies=retrieveKnowledge(knowledgeSnapshot,input.messages);
    const modelBrain = ephemeralRunBrain({ decisionLayer: supportRunDecisionLayer, exampleRetrievalEnabled: false, groundedModelContext: true,
      draftProvider: apiKey || gateway ? createSupportReplyOpenAIProvider({ apiKey, gateway, fetchImpl: guardedFetch })
          : createUnavailableSupportProvider(!supportConsent ? "MODEL_DATA_CONSENT_REQUIRED" : !supportBudgetApproved ? "MODEL_BUDGET_APPROVAL_REQUIRED" : !platformPricingCurrent ? "MODEL_PRICING_REVIEW_REQUIRED" : "MODEL_CREDENTIALS_MISSING"),
      policyPack: supportReplyPolicyPackWithExtra(relevantPolicies) });
    const brain = wrapBrainWithSupportReplyStyle(modelBrain, { loadLicenseMetrics: liveData.readOwnedLicenseUloMetrics });
    try {
      const result = await brain.prepare(input, { session, assertSession });
      if (meter) {
        if (meter.phase === "uncertain") await meter.fail();
        else await meter.settle(result?.errorCode ? "failed" : "succeeded");
      }
      await current();
      return { ...result, settingsRevision: settings?.revision ?? null, provenance: { ...result.provenance, policySources:(result.provenance?.policySources??[]).map(source=>{const p=relevantPolicies.find(p=>p.policyId===source.policyId);return p?.fileId?{...source,fileId:p.fileId,page:p.page,pageRevision:p.pageRevision,evidenceSourceIds:p.evidenceSourceIds,extractionProvider:p.extractionProvider,extractionTermsVersion:p.extractionTermsVersion}:p?.extractionProviders?{...source,extractionProviders:p.extractionProviders}:source;}), knowledgeSnapshot: { snapshotId: knowledgeSnapshot.snapshotId, sharedRevisionId: knowledgeSnapshot.sharedRevisionId, tenantRevisionId: knowledgeSnapshot.tenantRevisionId } } };
    } catch (error) {
      if (meter) await meter.fail();
      throw error;
    }
  } };
  const fixtureRunBrain = ephemeralRunBrain({ decisionLayer: supportRunDecisionLayer,
    draftProvider: createSyntheticSupportProvider(), policyPack: supportReplyPolicyPackWithExtra(), exampleRetrievalEnabled: false, groundedModelContext: true });
  const runDependencies = {
    store: supportBrainStore, manualSendEnabled: runtimeConfig.hostedMessagingEnabled || runtimeConfig.messagingLiveAccepted,
    maxDailyRunsForSession: supportRunDailyLimitForSession,
    maxTenantRunsForSession: supportRunTenantLimitForSession,
    loadTarget: async (session, selection) => {
      const target = session.supportFixture
        ? fixtureMessagingTarget({ licenseId: selection.licenseId, page: 1 }, session.supportFixture)
        : await liveData.readOwnedMessagingTarget(session, selection);
      return { ...target, supportEvidence: supportBrainEvidenceForTarget(target) };
    },
    loadSupportData: async (session, target, window) => {
      if (!session.supportFixture) return liveData.readOwnedSupportData(session, target, window);
      const fixture = session.supportFixture;
      const fact = (value, scope) => ({ state: "available", value, source: "synthetic-support-fixture", scope, readAt: window.endAt, observedAt: null });
      return { version: 1, conversationWindow: window,
        dailyLicense: { ...fact(fixture.statistics.licenseDaily.filter(row => row.date >= window.startAt.slice(0, 10) && row.date <= window.endAt.slice(0, 10)).map(row => ({ date: row.date, uptime: row.uptime, rewardMicros: String(row.sumMicros), allocationCount: row.allocationCount, recordedTaskBuckets: row.buckets })), "authenticated_uno_license_view"), measurementWindow: { startDate: window.startAt.slice(0, 10), endDate: window.endAt.slice(0, 10), timezone: "UTC", granularity: "calendar_day", currentDayMayBePartial: true } },
        ownerAccount: { kyc: fact(projectSupportKyc(fixture.kyc), "uno_owner_account"), withdrawals: { ...fact(projectSupportWithdrawals(fixture.rewards.withdrawals), "uno_owner_account"), historyPartial: false } },
        ulo: { earnings: unknownSupportFact(), kyc: unknownSupportFact(), withdrawals: unknownSupportFact(), taskInventory: unknownSupportFact("NO_VERIFIED_TASK_INVENTORY_READ") },
      };
    },
    loadConversation: async (session, target) => session.supportFixture
      ? fixtureMessagingTarget({ licenseId: target.licenseId, page: 1 }, session.supportFixture).conversationRecord
      : liveData.readMessagingConversation(session, target),
  };
  const supportRuns = createSupportRuns({ ...runDependencies, brain: supportRunBrain });
  const authorizeSupportDelivery = async input => {
    const run = await authorizeLunaDelivery(input, { runs: supportRuns, settings: draftSettings, enabled: supportAssistEnabled, selfService: settingsBacked(input.session) });
    const knowledgeGuard = await lunaKnowledge.assertSnapshot(input.session, run.provenance?.knowledgeSnapshot);
    return { ...run, knowledgeGuard };
  };
  const fixtureSupportRuns = createSupportRuns({
    ...runDependencies,
    // A fixture session has no billing tenant, so its runs use the fixed pilot
    // limits, and it never reads live license metrics with its synthetic token.
    // Live runs keep both.
    maxDailyRunsForSession: null,
    maxTenantRunsForSession: null,
    brain: wrapBrainWithSupportReplyStyle(fixtureRunBrain),
    manualSendEnabled: false,
  });
  const liveMessageAssist = createMessageAssist({
    sessions: walletSessions,
    readOwnedMessagingTarget: liveData.readOwnedMessagingTarget,
    readOwnedMessagingPage: liveData.readOwnedMessagingPage,
    readMessagingConversation: liveData.readMessagingConversation,
    source: "upstream",
  });

  // PR #19's manual scan deliberately asks the provider for its account-wide
  // conversation summary first. If that source is not enabled/verified, the
  // discovery callback returns an explicit unavailable coverage state rather
  // than walking every license and implying complete inbox coverage.
  const messageScan = createMessageScanService({
    store: messageScanStore,
    auditLog,
    discover: async ({ context, tenantId }) => {
      const automated = context?.automation === true;
      const session = isDemoSessionContext(context)
        ? fixtureSession
        : automated
          ? await walletSessions.requireTenantSession(tenantId)
          : await walletSessions.requireSession(context);
      if (automated && !isDemoSessionContext(context)) authorizeAccount(session, "account.read");
      if (isDemoSessionContext(context)) {
        const publicDemo = isPublicDemoContext(context);
        const fixture = demoFixture;
        const summary = publicDemo
          ? fixture.messaging.find(row => row.isArchived !== true && row.unreadCount > 0) ?? fixture.messaging[0] ?? null
          : null;
        const target = publicDemo
          ? summary ? fixtureMessagingTarget(new URLSearchParams({ licenseId: summary.licenseId, page: "1" }), fixture) : null
          : fixtureMessagingTarget(new URLSearchParams({ licenseId: FIXTURE_MESSAGING_LICENSE_ID, page: "1" }), fixture);
        const detail = target?.conversationRecord ?? null;
        const latestInbound = [...(detail?.messages ?? [])].reverse().find(message => message.senderUserId !== fixtureSession.subjectId) ?? null;
        return {
          coverage: { state: "complete", source: "synthetic-fixture", reason: null },
          candidates: latestInbound && target ? [{
            conversationId: detail.conversation.id,
            providerMessageId: latestInbound.id,
            latestMessageId: latestInbound.id,
            licenseId: detail.conversation.licenseId,
            alias: target.alias,
            unreadCount: publicDemo ? summary?.unreadCount ?? 1 : fixture.messaging[0]?.unreadCount ?? 1,
            latestActivityAt: latestInbound.sentAt,
          }] : [],
        };
      }
      try {
        const page = await liveData.readUnreadMessagingConversationPage(session);
        const partial = (page.candidates?.length ?? 0) >= 25;
        return {
          coverage: { state: partial ? "partial" : "complete", source: "messaging.conversations", reason: partial ? "MORE_UNREAD_CONVERSATIONS" : null },
          candidates: page.candidates,
        };
      } catch (cause) {
        return { coverage: { state: "unavailable", source: "messaging.conversations", reason: cause?.code ?? "MESSAGING_ACCOUNT_DISCOVERY_UNAVAILABLE" }, candidates: [] };
      }
    },
    triage: async (candidate, { context, tenantId }) => {
      const automated = context?.automation === true;
      const session = isDemoSessionContext(context) ? fixtureSession : automated ? await walletSessions.requireTenantSession(tenantId) : await walletSessions.requireSession(context);
      if (automated && !isDemoSessionContext(context)) authorizeAccount(session, "account.read");
      let target;
      let conversation;
      if (isDemoSessionContext(context)) {
        const fixture = isPublicDemoContext(context) ? demoFixture : authenticatedFixture;
        target = fixtureMessagingTarget(new URLSearchParams({ licenseId: candidate.licenseId, page: "1" }), fixture);
        conversation = target.conversationRecord;
      } else {
        target = await liveData.readOwnedMessagingTarget(session, { licenseId: candidate.licenseId, page: 1 });
        conversation = target.conversationId ? await liveData.readMessagingConversation(session, { ...target, subjectId: session.subjectId }) : null;
      }
      const result = await prepareInAppSupportReplyDraft(supportBrain, session, target, conversation, {
        threadId: candidate.conversationId,
        loadLicenseMetrics: liveData.readOwnedLicenseUloMetrics,
      });
      const decision = result.decision;
      const state = decision?.route === "no_action" || result.state === "unavailable" && !result.draft
        ? "waiting"
        : decision?.route === "ready" && result.draft
          ? "drafts_ready"
          : "needs_you";
      return {
        state,
        summary: result.summary,
        draft: result.draft,
        decision,
        source: result.source,
        reasonCode: decision?.reason ?? result.escalationRecommendation?.reason ?? null,
      };
    },
  });

  // Background scans and Queue work share one durable boundary. Serialize
  // flushes so an automation completion cannot precede its source scan row.
  let flushTail = Promise.resolve();
  const flushStorage = () => {
    const previous = flushTail.catch(() => {});
    const current = previous.then(() => storage.flush());
    flushTail = current.catch(() => {});
    return current;
  };
  // All auth commits, including those initiated by workspace/background work,
  // share one ordered queue. It never waits for the workspace flush tail, so a
  // slow dashboard write cannot hold a sign-in cookie hostage.
  let authFlushTail = Promise.resolve();
  const flushAuthStorage = () => {
    const current = authFlushTail.then(() => authStorage.flush());
    authFlushTail = current.catch(() => {});
    return current;
  };
  flushBillingStorage = flushStorage;

  const rewardAutomation = createRewardReviewService({
    store: rewardReviewStore,
    messageScan,
    requireTenantSession: walletSessions.requireTenantSession,
    authorizeAccount,
    readLicenseIdentities: liveData.readLicenseIdentities,
    readLicenseDailyHistory: liveData.readLicenseDailyHistory,
    sendQueue: typeof env.AUTOMATION_QUEUE?.send === "function"
      ? message => env.AUTOMATION_QUEUE.send(message)
      : null,
    persistMessageScan: flushStorage,
  });
  const uloReplyConfig = uloReplyGlobalConfig(env);
  const prepareUloReplyDraft = uloReplyStore
    ? createUloReplyDraftPreparer({
      store: supportBrainStore,
      supportBrainThreadInput,
      loadLicenseMetrics: liveData.readOwnedLicenseUloMetrics,
      lunaSettings: draftSettings,
      lunaKnowledge: knowledgeStore ? lunaKnowledge : null,
      retrieveKnowledge,
      upstreamFetch,
      selfServiceLuna: settingsBacked,
      supportConsent,
      supportBudgetApproved,
      platformTenantId: supportAssistTenant,
      openAiApiKey: env.OPENAI_API_KEY,
      createAiMeter,
      decisionLayer: supportDecisionLayer,
    })
    : null;
  // Same binding the ULO automation uses: a stable per-owner key, so a send can
  // still be read back after the owner signs in again.
  const agentMessagingSessions = session => ({
    requireSession: async () => session,
    assertCurrentSession: (_context, expected) => {
      if (expected !== session) throw new ProviderError("SIGN_IN_REQUIRED", 401);
      walletSessions.assertCurrentTenantSession(session.tenantId, session);
    },
    confirmationSessionKey: () => createHash("sha256").update(`agent-reply:v1:${session.tenantId}:${session.subjectId}`).digest("hex"),
  });
  const uloReplyAutomation = uloReplyStore && prepareUloReplyDraft
    ? createUloReplyAutomation({
      store: uloReplyStore,
      getPreferences: ({ tenantId }) => rewardReviewStore.getPreferences({ tenantId }),
      listPollTenants: () => rewardReviewStore.listEnabledTenants({ kind: "ulo_reply" }),
      liveData,
      prepareDraft: prepareUloReplyDraft,
      messagingForTenantSession: (_session, sessionsAdapter) => tenantMessagingFactory(sessionsAdapter),
      requireTenantSession: walletSessions.requireTenantSession,
      authorizeAccount,
      auditLog,
      config: uloReplyConfig,
      // A Grok broadcast is an operator message in every conversation but not a reply.
      listBroadcastBodies: typeof grokBroadcastStore?.listRecentBroadcastBodies === "function"
        ? ({ tenantId }) => grokBroadcastStore.listRecentBroadcastBodies({ tenantId })
        : null,
    })
    : null;
  const grokBroadcastConfig = grokBroadcastGlobalConfig(env);
  const earningsDailyAutomation = createEarningsDailyAutomation({
    liveData,
    requireTenantSession: walletSessions.requireTenantSession,
    authorizeAccount,
    config: uloReplyConfig,
  });
  const grokLeaseExtend = createGrokLeaseExtend({
    liveData,
    requireTenantSession: walletSessions.requireTenantSession,
    authorizeAccount,
    request: providerRequest,
    store: grokLeaseExtendStore,
    config: grokLeaseExtendConfig(env),
    auditLog,
  });
  const grokStaleLeaseReport = createGrokStaleLeaseReport({
    liveData,
    requireTenantSession: walletSessions.requireTenantSession,
    authorizeAccount,
    config: grokBroadcastConfig,
  });
  const grokLicenseMetrics = createGrokLicenseMetrics({
    liveData,
    requireTenantSession: walletSessions.requireTenantSession,
    authorizeAccount,
    config: grokBroadcastConfig,
    // Read-only queue row lookup, used only to resolve a queueId to its license.
    getQueueItem: uloReplyStore ? args => uloReplyStore.getQueue(args) : null,
    now,
  });
  const grokBulkStaleLeaseReport = createGrokBulkStaleLeaseReport({
    liveData,
    requireTenantSession: walletSessions.requireTenantSession,
    authorizeAccount,
    store: env.DB ? createD1GrokBulkStaleReportStore(env.DB) : null,
    config: grokBroadcastConfig,
    claimStatuses: createCcvClaimStatusResolver({ env, fetchImpl: upstreamFetch, now, bulk: true, timeoutMs: 15_000 }),
    now,
  });
  // Execute stays off unless GROK_STALE_REVOKE_EXECUTE_ENABLED=1; the audit
  // ledger is D1-only, and a live deployment without the binding fails closed.
  const grokStaleLeaseRevoke = createGrokStaleLeaseRevoke({
    liveData,
    requireTenantSession: walletSessions.requireTenantSession,
    authorizeAccount,
    request: providerRequest,
    store: env.DB
      ? createD1GrokStaleRevokeStore({ db: env.DB })
      : runtimeConfig.mode === "live" ? createUnavailableGrokStaleRevokeStore() : createMemoryGrokStaleRevokeStore(),
    config: grokBroadcastConfig,
    revokeConfig: grokStaleRevokeConfig(env),
    // CCV's signed claim-status endpoint. Without CCV_NODEHUB_CLAIM_STATUS_SECRET
    // it answers nothing, and every lease is held as claim_status_unknown.
    claimStatuses: createCcvClaimStatusResolver({ env, fetchImpl: upstreamFetch, now }),
    auditLog,
  });
  const grokLicensePassReadyPool = createGrokLicensePassReadyPool({
    licensePass,
    config: grokLicensePassReadyPoolConfig(env),
    auditLog,
  });
  const grokBroadcastAutomation = grokBroadcastStore
    ? createGrokBroadcastAutomation({
      store: grokBroadcastStore,
      getPreferences: ({ tenantId }) => rewardReviewStore.getPreferences({ tenantId }),
      messagingBroadcast,
      readMessagingEligibility: liveData.readMessagingEligibility,
      messagingForTenantSession: (_session, sessionsAdapter) => tenantMessagingFactory(sessionsAdapter),
      request: providerRequest,
      requireTenantSession: walletSessions.requireTenantSession,
      tenantSessions: walletSessions,
      authorizeAccount,
      onRecipientDispatched: createGrokBroadcastContactCallback({
        enabled: communityReviewEnabled,
        contactReservedBeforeDispatch: runtimeConfig.hostedMessagingEnabled,
        communityAccess,
        broadcastCommunity,
        readOwnedMessagingTarget: liveData.readOwnedMessagingTarget,
      }),
      auditLog,
      config: grokBroadcastConfig,
    })
    : null;
  const communityPlanner = createBroadcastCommunityPlanner({
    store: communityStore, community: broadcastCommunity,
    accepted: communityReviewEnabled && (COMMUNITY_BACKGROUND_ACCEPTED || communityExecutor.enabled) && env.NODEHUB_COMMUNITY_BACKGROUND === '1',
    scopedTenant:communityExecutor.tenantId,
    defaultTenant: env.NODEHUB_COMMUNITY_DEFAULT_TENANT_ID ?? null,
    requireTenantSession: walletSessions.requireTenantSession,
    scheduleDelivery:communityDelivery.scheduleTenant,
    audienceForSession: messagingBroadcast.communityAudienceForSession,
    sendQueue: typeof env.AUTOMATION_QUEUE?.send === 'function' ? message => env.AUTOMATION_QUEUE.send(message) : null,
  });

  /**
   * Run work that outlives the response that started it.
   *
   * A Worker may be recycled the moment the response is written, so work that is
   * deliberately detached from the answer is handed to the runtime's own lifetime
   * hook when the request carries one; on a Node-style request the process keeps
   * the promise alive and this boundary catches its rejection rather than leaving
   * it unhandled. Every durable write the work queues is flushed afterwards,
   * because the request boundary's own flush has already run by then - a store
   * delta queued after that flush is otherwise never written.
   */
  const superviseDetachedWork = (req, work, { failureEvent, persistEvent }) => {
    const background = Promise.resolve(work)
      .catch(error => {
        console.error(JSON.stringify({ event: failureEvent, code: error?.code ?? error?.message ?? "unknown" }));
      })
      .then(() => flushStorage())
      .catch(error => {
        console.error(JSON.stringify({ event: persistEvent, code: error?.code ?? error?.message ?? "unknown" }));
      });
    if (typeof req.waitUntil === "function") {
      try { req.waitUntil(background); return; } catch { /* Node-style requests have no Worker lifetime hook. */ }
    }
    void background;
  };
  const scheduleMessageScanExecution = (req, execution) => superviseDetachedWork(req, execution, {
    failureEvent: "message_scan_background_failed",
    persistEvent: "message_scan_background_persist_failed",
  });
  // The replacement license index is built behind the row-complete answer that
  // served a stale snapshot, so the operator never waits for the provider walk
  // that replaces it. That work is still real: it is the only thing that
  // freshens the store, so it is kept alive here and its writes are flushed.
  const scheduleLicenseIndexRefresh = (req, work) => superviseDetachedWork(req, work, {
    failureEvent: "license_directory_refresh_failed",
    persistEvent: "license_directory_refresh_persist_failed",
  });

  async function verifyAndClaimGrokRequest({ secret, timestampHeader, signatureHeader, method, path, rawBody }) {
    // A process-local cache is sufficient for local synthetic work, but it
    // cannot enforce one-time delivery across Worker isolates. Live HMAC
    // integrations fail closed unless the shared D1 replay table is present.
    if (runtimeConfig.mode === "live" && !env.DB) throw new ProviderError("ULO_REPLY_GROK_REPLAY_UNAVAILABLE", 503);
    const now = Date.now();
    // NODEHUB_GROK_BOT_HMAC_SECRET_NEXT, when set, is accepted alongside the
    // primary so the Grok callers can rotate without a coordinated cutover.
    const proof = verifyGrokBotRequest({
      secret, nextSecret: parseGrokBotSecret(env.NODEHUB_GROK_BOT_HMAC_SECRET_NEXT),
      timestampHeader, signatureHeader, method, path, rawBody, now: () => now,
    });
    let claimed;
    try { claimed = await grokHmacReplayStore.claim({ ...proof, now }); }
    catch { throw new ProviderError("ULO_REPLY_GROK_REPLAY_UNAVAILABLE", 503); }
    if (!claimed) throw new ProviderError("ULO_REPLY_GROK_REPLAY", 409);
    return proof;
  }

  const handleRequest = async function bffRequestHandler(req, res) {
    if (refreshDemoFixture()) demoLicenseDirectory.invalidate(fixtureSession);
    const requestId = randomUUID();
    const requestOrigin = req.headers.origin;
    // Parsed before the origin check because the License Pass Widget is claimed
    // from the tenant's own website: that origin is deliberately not on this
    // deployment's allowlist, and the public widget paths below are the only
    // ones allowed to answer a caller the allowlist has never seen.
    const url = new URL(req.url ?? "/", "http://localhost");
    const publicLicensePassRequest = isPublicLicensePassRequest(url.pathname);
    const publicLicensePassReplay = url.pathname === LICENSE_PASS_REPLAY_ROUTE;
    const hostOrigin = runtimeConfig.allowedOrigins.find(origin => new URL(origin).host === req.headers.host);
    const localDemoSession = runtimeConfig.demoSessionEnabled
      && isLoopbackRequest(req)
      && (!requestOrigin || isLoopbackOrigin(requestOrigin));
    let publicDemoSession = (runtimeConfig.publicDemoEnabled || runtimeConfig.previewDemo)
      && hostOrigin
      && hasPublicDemoCookie(hostOrigin, req.headers.cookie);
    const allowedOrigin = requestOrigin && runtimeConfig.allowedOrigins.includes(requestOrigin) ? requestOrigin : undefined;

    const earlyMatchVerify = url.pathname === EARLY_MATCH_VERIFY_ROUTE;
    if (requestOrigin && !allowedOrigin && !publicLicensePassRequest && !earlyMatchVerify) {
      json(res, 403, errorBody("CORS_ORIGIN_NOT_ALLOWED"), requestId);
      return;
    }

    // This bearer-only endpoint does not participate in browser CORS.
    if ([LICENSE_PASS_OPERATOR_REVOKE_ROUTE, '/api/operator/license-pass/bulk-revoke', STORAGE_REKEY_ROUTE].includes(url.pathname) && req.method === "OPTIONS") {
      json(res, 405, { status: "refused", reasonCode: "METHOD_NOT_ALLOWED", old_code_rejection: "unverified" }, requestId);
      return;
    }

    if (req.method === "OPTIONS") {
      res.statusCode = 204;
      res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
      // A public widget preflight is answered for any origin and never offers
      // credentials: the caller is a page on the tenant's site, and the claim
      // key is a request header rather than a cookie.
      res.setHeader("access-control-allow-headers", publicLicensePassRequest ? `content-type, ${LICENSE_PASS_CLAIM_HEADER}` : "content-type");
      if (publicLicensePassRequest) {
        res.setHeader("access-control-allow-origin", "*");
      } else if (allowedOrigin) {
        res.setHeader("access-control-allow-origin", allowedOrigin);
        res.setHeader("access-control-allow-credentials", "true");
      }
      res.setHeader("vary", "Origin");
      res.end();
      return;
    }

    const sessionContext = agentRequests.get(req) ?? { origin: hostOrigin, cookieHeader: req.headers.cookie, clientId: req.socket.remoteAddress };
    let liveSessionPresent = false;
    const ownerLicensePassRequest = url.pathname === LICENSE_PASS_LIST_ROUTE
      || url.pathname === LICENSE_PASS_CONFIG_ROUTE
      || url.pathname === LICENSE_PASS_ACTIVITY_ROUTE
      || url.pathname === LICENSE_PASS_ACTIVATE_ROUTE
      || url.pathname === LICENSE_PASS_RECONCILE_ROUTE;
    // Demo License Pass stays on the in-memory fixture. Resolving a live wallet
    // cookie here would refresh provider credentials and could stall the page
    // before the synthetic dispenser is read. A demo request must not touch a
    // real tenant or Unetwork.
    const syntheticDemoLicensePass = publicDemoSession && (ownerLicensePassRequest || publicLicensePassRequest);
    // A replay-only License Pass request is deliberately independent of the
    // browser's dashboard session. In public demo mode, resolving a second
    // session cookie here could refresh provider credentials and persist them
    // before the read-only replay handler runs.
    if (!url.pathname.startsWith("/api/auth/") && !syntheticDemoLicensePass && !publicLicensePassReplay && runtimeConfig.mode === "live" && hostOrigin && (publicDemoSession || url.pathname === "/api/demo/session" && req.method === "GET")) {
      try { await walletSessions.requireSession(sessionContext); liveSessionPresent = true; publicDemoSession = false; }
      catch (error) {
        if (error.status !== 401) { json(res, error.status ?? 503, errorBody(error.code ?? "AUTHENTICATION_UNAVAILABLE"), requestId, allowedOrigin); return; }
      }
    }
    const demoSessionForRequest = !publicLicensePassReplay && Boolean((localDemoSession || publicDemoSession) && !liveSessionPresent);
    const fixtureRequest = runtimeConfig.mode === "fixture" || demoSessionForRequest;

    if (url.pathname === "/api/demo/session") {
      if (req.method !== "GET" && req.method !== "DELETE") {
        json(res, 405, errorBody("METHOD_NOT_ALLOWED"), requestId, allowedOrigin);
        return;
      }
      const demoRouteEnabled = runtimeConfig.demoSessionEnabled || runtimeConfig.publicDemoEnabled || runtimeConfig.previewDemo;
      if (!demoRouteEnabled || !hostOrigin || (requestOrigin && requestOrigin !== hostOrigin) || req.headers["sec-fetch-site"] === "cross-site") {
        json(res, 404, errorBody("DEMO_MODE_DISABLED"), requestId, allowedOrigin);
        return;
      }
      if (req.method === "GET" && liveSessionPresent) {
        json(res, 409, errorBody("DEMO_SESSION_CONFLICT"), requestId, allowedOrigin);
        return;
      }
      res.setHeader("set-cookie", serializePublicDemoCookie(hostOrigin, req.method === "GET" ? PUBLIC_DEMO_MAX_AGE_SECONDS : 0));
      const data = req.method === "GET" ? demoSessionView() : { source: "unetwork", authenticated: false, walletAddress: null, chainId: null, expiresAt: null };
      json(res, 200, {
        version: 1,
        route: "/api/demo/session",
        ok: true,
        data,
      }, requestId, allowedOrigin);
      return;
    }

    if (url.pathname.startsWith("/api/auth/") || (runtimeConfig.mode === "live" && url.pathname === "/api/session")) {
      if (runtimeConfig.mode !== "live") {
        json(res, 503, errorBody("LIVE_MODE_REQUIRED"), requestId, allowedOrigin);
        return;
      }
      if (!hostOrigin || (requestOrigin && requestOrigin !== hostOrigin) || req.headers["sec-fetch-site"] === "cross-site") {
        json(res, 403, errorBody("AUTH_ORIGIN_INVALID"), requestId, allowedOrigin);
        return;
      }
      try {
        if (url.pathname === "/api/session") {
          if (req.method !== "GET") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
          const session = demoSessionForRequest ? demoSessionView() : await walletSessions.session(sessionContext);
          if (session.authenticated && !demoSessionForRequest) {
            const expected = walletSessions.currentSession(sessionContext);
            await refreshTenantBillingForSession(expected);
            const publicTenant = tenantDirectory.publicSession(expected);
            const monthlyAiRunLimit = publicTenant.entitlements.limits.monthlyAiRuns;
            const aiRunUsage = await publicAiRunUsageForSession(expected, monthlyAiRunLimit);
            return () => {
              try {
                walletSessions.assertCurrentSession(sessionContext, expected);
                const tenant = tenantDirectory.resolveSession(expected);
                const lunaSettingsAvailable = selfServiceLuna && Boolean(env.DB) && tenant.owner.subjectId === expected.subjectId && tenant.owner.walletAddress === expected.walletAddress.toLowerCase();
                const communityAvailable = communityAccess.allows(expected) && tenant.owner.subjectId === expected.subjectId && tenant.owner.walletAddress === expected.walletAddress.toLowerCase();
                json(res, 200, { version: 1, route: "/api/session", state: "ok", data: { ...session, ...publicTenant, aiRunUsage, lunaSettingsAvailable, communityAvailable }, sources: [{ id: "auth.user", state: "ok" }] }, requestId, allowedOrigin);
              } catch (error) {
                json(res, error.status ?? 502, errorBody(error.code ?? "AUTH_FAILED"), requestId, allowedOrigin);
              }
            };
          }
          json(res, 200, { version: 1, route: "/api/session", state: "ok", data: { ...session, lunaSettingsAvailable: false }, sources: [{ id: "auth.user", state: session.authenticated ? "ok" : "unavailable" }] }, requestId, allowedOrigin);
        } else {
          if (req.method !== "POST") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
          if (requestOrigin !== hostOrigin) throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
          if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw new ProviderError("JSON_CONTENT_TYPE_REQUIRED", 415);
          const body = await readJsonBody(req, LOCAL_AUTH_MAX_BODY_BYTES);
          let result;
          if (url.pathname === "/api/auth/challenge") result = await walletSessions.challenge({ ...sessionContext, address: body.address, chainId: body.chainId, rememberDevice: body.rememberDevice });
          else if (url.pathname === "/api/auth/verify") {
            result = await walletSessions.verify({ ...sessionContext, message: body.message, signature: body.signature });
            if (result.accountId) {
              try {
                // Automation preferences and work reference the tenant row.
                // Commit the just-provisioned account and session before the
                // automation adapter performs its direct D1 writes.
                await flushAuthStorage();
                const activeSession = await walletSessions.requireTenantSession(result.accountId);
                await rewardAutomation.onSignIn({ tenantId: activeSession.tenantId, subjectId: activeSession.subjectId });
              } catch (error) {
                const code = typeof error?.code === "string" && /^[A-Z0-9_:-]{1,96}$/.test(error.code) ? error.code : "AUTOMATION_SIGNIN_RESUME_FAILED";
                console.error(JSON.stringify({ event: "automation_signin_resume_failed", code }));
              }
            }
            // Recorded after the exchange, with the account the session was
            // provisioned into. The wallet address is deliberately not part of
            // the metadata: `accounts` is where an address is recorded.
            auditLog.record({
              eventType: "login_success",
              accountId: result.accountId ?? null,
              metadata: { chainId: result.chainId, origin: hostOrigin, planId: result.planId },
            });
          }
          else if (url.pathname === "/api/auth/logout") {
            // The broker loads the session row back before it revokes it, so the
            // tenant it returns is the account this sign-out is actually
            // removing — attested by the row, never by the request. Destructured
            // out here, the way `setCookie`/`setCookies` are below, because the
            // sign-out reply is anonymous by design and `publicResult` is spread
            // straight into it.
            const { accountId, ...logoutResult } = await walletSessions.logout(sessionContext);
            result = logoutResult;
            auditLog.record({ eventType: "logout", accountId: accountId ?? null, metadata: { upstreamRevoked: logoutResult.upstreamRevoked === true } });
          }
          else throw new ProviderError("APP_ROUTE_NOT_FOUND", 404);
          const { setCookie, setCookies, ...publicResult } = result;
          if (url.pathname === "/api/auth/verify") {
            const verifiedContext = { ...sessionContext, cookieHeader: setCookies.map(value => value.split(";")[0]).join("; ") };
            const expected = walletSessions.currentSession(verifiedContext);
            return () => {
              try {
                walletSessions.assertCurrentSession(verifiedContext, expected);
                res.setHeader("set-cookie", [...setCookies, serializePublicDemoCookie(hostOrigin, 0)]);
                json(res, 200, { version: 1, ok: true, ...publicResult }, requestId, allowedOrigin);
              } catch (error) {
                json(res, error.status ?? 502, errorBody(error.code ?? "AUTH_FAILED"), requestId, allowedOrigin);
              }
            };
          }
          return () => {
            if (setCookies || setCookie) res.setHeader("set-cookie", url.pathname === "/api/auth/logout" ? [...(setCookies ?? [setCookie]), serializePublicDemoCookie(hostOrigin, 0)] : setCookies ?? setCookie);
            json(res, 200, { version: 1, ok: true, ...publicResult }, requestId, allowedOrigin);
          };
        }
      } catch (error) {
        // A failed exchange is the security event worth keeping: it is what a
        // credential-stuffing attempt looks like from here. The reason is the
        // broker's own code — never the message or signature that was presented.
        if (url.pathname === "/api/auth/verify") {
          auditLog.record({ eventType: "login_failed", accountId: null, metadata: { reason: error.code ?? "AUTHENTICATION_FAILED" } });
        }
        json(res, error.status ?? 500, errorBody(error.code ?? "AUTHENTICATION_FAILED"), requestId, allowedOrigin);
      }
      return;
    }

    if (url.pathname === "/api/health") {
      if (req.method !== "GET") {
        json(res, 405, errorBody("METHOD_NOT_ALLOWED"), requestId, allowedOrigin);
        return;
      }
      json(res, 200, healthResponse(runtimeConfig.mode), requestId, allowedOrigin);
      return;
    }

    // Stripe calls this server-to-server, so it carries no Origin and is
    // deliberately outside the browser origin allowlist path. Authority is the
    // signature, not an origin: an unverified body is rejected before it can
    // change a subscription.
    if (url.pathname === BILLING_WEBHOOK_ROUTE) {
      if (req.method !== "POST") {
        json(res, 405, errorBody("METHOD_NOT_ALLOWED"), requestId, allowedOrigin);
        return;
      }
      if (runtimeConfig.mode !== "live") {
        json(res, 503, errorBody("LIVE_MODE_REQUIRED"), requestId, allowedOrigin);
        return;
      }
      try {
        const rawBody = await readRawBody(req, BILLING_MAX_BODY_BYTES);
        const result = await billingWebhook.receive({ rawBody, signature: req.headers["stripe-signature"] });
        // Record a subscription change only on first application. A verified
        // duplicate still returns the stored account id, which lets reservation
        // cleanup retry safely without applying the subscription state twice.
        if (result.state === "applied") {
          auditLog.record({
            eventType: "subscription_changed",
            accountId: result.accountId ?? null,
            metadata: { eventId: result.eventId, planId: result.planId, status: result.subscriptionStatus },
          });
        }
        if (result.accountId
          && ["test", "live"].includes(stripeBilling.configuration.mode)
          && stripeBilling.configuration.active) {
          // The reservation may only be released after the corresponding
          // subscription state is durably committed. Retries are safe because
          // the reservation release checks its Stripe Checkout session link.
          try { await flushStorage(); }
          catch { throw new StripeBillingError("BILLING_CHECKOUT_RESERVATION_RELEASE_UNAVAILABLE", 503); }
          let currentSubscriptionId;
          try { currentSubscriptionId = tenantDirectory.getTenant(result.accountId).subscription.subscriptionId; }
          catch { throw new StripeBillingError("BILLING_CHECKOUT_RESERVATION_RELEASE_UNAVAILABLE", 503); }
          if (!currentSubscriptionId) throw new StripeBillingError("BILLING_CHECKOUT_RESERVATION_RELEASE_UNAVAILABLE", 503);
          await stripeBilling.releaseCheckoutReservationForSubscription({ accountId: result.accountId, subscriptionId: currentSubscriptionId });
        }
        auditLog.record({
          eventType: "billing_event_processed",
          accountId: result.accountId ?? null,
          metadata: { eventId: result.eventId, state: result.state },
        });
        // A delivery acknowledgement, not a read of the tenant: the caller
        // supplied the account id, so echoing it back would put a tenant
        // identifier in a response body for no operational gain.
        json(res, 200, { version: 1, route: BILLING_WEBHOOK_ROUTE, state: "ok", data: { state: result.state, eventId: result.eventId } }, requestId, allowedOrigin);
      } catch (error) {
        auditLog.record({ eventType: "billing_webhook_rejected", accountId: null, metadata: { reason: billingAuditReason(error) } });
        json(res, error.status ?? 500, errorBody(error.code ?? "BILLING_WEBHOOK_FAILED"), requestId, allowedOrigin);
      }
      return;
    }

    if ([BILLING_STATUS_ROUTE, BILLING_INVOICES_ROUTE, BILLING_CHECKOUT_ROUTE, BILLING_PORTAL_ROUTE].includes(url.pathname)) {
      const billingAction = url.pathname === BILLING_STATUS_ROUTE ? "status"
        : url.pathname === BILLING_INVOICES_ROUTE ? "invoices"
          : url.pathname === BILLING_CHECKOUT_ROUTE ? "checkout" : "portal";
      let billingSession = null;
      try {
        if (runtimeConfig.mode !== "live") throw new StripeBillingError("BILLING_LIVE_MODE_REQUIRED", 503);
        if (!hostOrigin || (requestOrigin && requestOrigin !== hostOrigin) || req.headers["sec-fetch-site"] === "cross-site") throw new StripeBillingError("BILLING_ORIGIN_REQUIRED", 403);
        if ([...url.searchParams.keys()].length) throw new StripeBillingError("BILLING_REQUEST_INVALID", 400);
        const isRead = url.pathname === BILLING_STATUS_ROUTE || url.pathname === BILLING_INVOICES_ROUTE;
        if (req.method !== (isRead ? "GET" : "POST")) throw new StripeBillingError("METHOD_NOT_ALLOWED", 405);
        if (!isRead && requestOrigin !== hostOrigin) throw new StripeBillingError("BILLING_ORIGIN_REQUIRED", 403);
        if (!isRead && !/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw new StripeBillingError("JSON_CONTENT_TYPE_REQUIRED", 415);
        // The public demo has no tenant or Stripe customer. Answer the reads with
        // billing switched off (a 401 here made the client end the demo), and
        // refuse checkout and portal without calling Stripe.
        if (demoSessionForRequest) {
          if (!isRead) throw new StripeBillingError("BILLING_DEMO_UNAVAILABLE", 403);
          json(res, 200, { version: 1, route: url.pathname, state: "ok", data: demoBillingData(url.pathname) }, requestId, allowedOrigin);
          return;
        }
        const session = await walletSessions.requireSession(sessionContext);
        await refreshTenantBillingForSession(session);
        billingSession = session;
        let data;
        if (url.pathname === BILLING_STATUS_ROUTE) data = await stripeBilling.status(session);
        else if (url.pathname === BILLING_INVOICES_ROUTE) data = await stripeBilling.invoices(session);
        else {
          const body = await readJsonBody(req, 4096);
          if (!body || typeof body !== "object" || Array.isArray(body)) throw new StripeBillingError("BILLING_REQUEST_INVALID", 400);
          const keys = Object.keys(body);
          const idempotencyKey = req.headers["idempotency-key"];
          if (typeof idempotencyKey !== "string") throw new StripeBillingError("BILLING_IDEMPOTENCY_KEY_INVALID", 400);
          if (url.pathname === BILLING_CHECKOUT_ROUTE) {
            if (keys.length !== 1 || keys[0] !== "planId" || typeof body.planId !== "string") throw new StripeBillingError("BILLING_REQUEST_INVALID", 400);
            data = await stripeBilling.checkout(session, { origin: hostOrigin, planId: body.planId, idempotencyKey });
          } else {
            if (keys.length !== 0) throw new StripeBillingError("BILLING_REQUEST_INVALID", 400);
            data = await stripeBilling.portal(session, { origin: hostOrigin, idempotencyKey });
          }
        }
        walletSessions.assertCurrentSession(sessionContext, session);
        if (!isRead) auditLog.record({ eventType: "billing_action", accountId: session.tenantId, metadata: { action: billingAction, state: "completed" } });
        json(res, 200, { version: 1, route: url.pathname, state: "ok", data }, requestId, allowedOrigin);
      } catch (error) {
        auditLog.record({
          eventType: "billing_action",
          accountId: billingSession?.tenantId ?? null,
          metadata: { action: billingAction, state: "failed", reason: billingAuditReason(error) },
        });
        json(res, error.status ?? 500, errorBody(error.code ?? "BILLING_REQUEST_FAILED"), requestId, allowedOrigin);
      }
      return;
    }

    if (url.pathname.startsWith(AGENT_ROUTE_PREFIX)) {
      await handleAgentRoute({
        agent: agentService, req, res, url, requestId, allowedOrigin, hostOrigin, requestOrigin, sessionContext, json, errorBody, readJsonBody,
        mode: runtimeConfig.mode, demo: demoSessionForRequest,
      });
      return;
    }

    if (url.pathname === ULO_REPLY_DECIDE_ROUTE) {
      if (!uloReplyAutomation) {
        json(res, 503, errorBody("ULO_REPLY_UNAVAILABLE"), requestId, allowedOrigin);
        return;
      }
      try {
        if (req.method !== "POST") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
        const signedDecide = req.headers[GROK_SIGNATURE_HEADER] !== undefined || req.headers[GROK_TIMESTAMP_HEADER] !== undefined;
        if (signedDecide) {
          // Server-to-server Grok callers authenticate with the HMAC headers.
          // They do not carry a browser origin, cookie, or a particular User-Agent.
          if (url.search || !/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) {
            throw new ProviderError("ULO_REPLY_BODY_INVALID", 400);
          }
          const rawBody = await readRawBody(req, ULO_REPLY_MAX_BODY_BYTES);
          await verifyAndClaimGrokRequest({
            secret: uloReplyConfig.grokSecret,
            timestampHeader: req.headers[GROK_TIMESTAMP_HEADER],
            signatureHeader: req.headers[GROK_SIGNATURE_HEADER],
            method: "POST",
            path: url.pathname,
            rawBody,
          });
          let body;
          try { body = JSON.parse(rawBody); }
          catch { throw new ProviderError("ULO_REPLY_BODY_INVALID", 400); }
          if (!body || typeof body !== "object" || Array.isArray(body)) throw new ProviderError("ULO_REPLY_BODY_INVALID", 400);
          const tenantId = assertGrokTenantId(body.tenantId);
          if (typeof body.queueId !== "string" || !body.queueId) throw new ProviderError("ULO_REPLY_QUEUE_INVALID", 400);
          const result = await uloReplyAutomation.decide({
            tenantId,
            queueId: body.queueId,
            decision: body.decision,
            body: body.body ?? null,
            hmacAuthorized: true,
          });
          json(res, 200, { version: 1, route: url.pathname, state: "ok", data: result }, requestId, allowedOrigin);
          return;
        }
        if (!hostOrigin || requestOrigin !== hostOrigin || req.headers["sec-fetch-site"] === "cross-site") {
          throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
        }
        if (url.search || !/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) {
          throw new ProviderError("ULO_REPLY_BODY_INVALID", 400);
        }
        const body = await readJsonBody(req, ULO_REPLY_MAX_BODY_BYTES);
        if (!body || typeof body !== "object" || Array.isArray(body)
          || Object.keys(body).some(key => !["queueId", "decision", "body"].includes(key))
          || typeof body.queueId !== "string" || !body.queueId) {
          throw new ProviderError("ULO_REPLY_BODY_INVALID", 400);
        }
        const session = await walletSessions.requireSession(sessionContext);
        assertTenantOwner(session);
        const result = await uloReplyAutomation.decide({
          tenantId: session.tenantId,
          queueId: body.queueId,
          decision: body.decision,
          body: body.body ?? null,
          ownerApproval: {
            tenantId: session.tenantId,
            assertCurrent: async () => {
              await walletSessions.assertCurrentSession(sessionContext, session);
              assertTenantOwner(session);
            },
          },
        });
        await walletSessions.assertCurrentSession(sessionContext, session);
        assertTenantOwner(session);
        json(res, 200, { version: 1, route: url.pathname, state: "ok", data: result }, requestId, allowedOrigin);
      } catch (error) {
        const resolved = automationRouteErrorResponse(error, {
          defaultCode: "ULO_REPLY_FAILED",
          internalCode: "ULO_REPLY_INTERNAL",
          logEvent: "ulo_reply_route_error",
        });
        if (resolved.log) console.error(JSON.stringify(resolved.log));
        json(res, resolved.status, errorBody(resolved.code), requestId, allowedOrigin);
      }
      return;
    }

    if (url.pathname === GROK_LICENSE_PASS_READY_LIMIT_ROUTE || url.pathname === GROK_LICENSE_PASS_REPLENISH_ROUTE) {
      try {
        if (req.method !== "POST") {
          json(res, 405, errorBody("METHOD_NOT_ALLOWED"), requestId, allowedOrigin);
          return;
        }
        if (url.search || !/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) {
          throw new ProviderError("LICENSE_PASS_READY_AUTOMATION_BODY_INVALID", 400);
        }
        const rawBody = await readRawBody(req, 8192);
        await verifyAndClaimGrokRequest({
          secret: grokLicensePassReadyPoolConfig(env).grokSecret,
          timestampHeader: req.headers[GROK_TIMESTAMP_HEADER],
          signatureHeader: req.headers[GROK_SIGNATURE_HEADER],
          method: "POST",
          path: url.pathname,
          rawBody,
        });
        let parsed;
        try { parsed = JSON.parse(rawBody); }
        catch { throw new ProviderError("LICENSE_PASS_READY_AUTOMATION_BODY_INVALID", 400); }
        const data = url.pathname === GROK_LICENSE_PASS_READY_LIMIT_ROUTE
          ? await grokLicensePassReadyPool.setReadyLimit(parseGrokLicensePassReadyLimitBody(parsed))
          : await grokLicensePassReadyPool.replenish(parseGrokLicensePassReplenishBody(parsed));
        json(res, 200, { version: 1, route: url.pathname, state: "ok", data }, requestId, allowedOrigin);
      } catch (error) {
        const resolved = automationRouteErrorResponse(error, {
          defaultCode: "LICENSE_PASS_READY_AUTOMATION_FAILED",
          internalCode: "LICENSE_PASS_READY_AUTOMATION_INTERNAL",
          logEvent: "license_pass_ready_automation_route_error",
        });
        if (resolved.log) console.error(JSON.stringify(resolved.log));
        json(res, resolved.status, errorBody(resolved.code), requestId, allowedOrigin);
      }
      return;
    }

    if (url.pathname === GROK_LEASE_EXTEND_ROUTE) {
      try {
        if (req.method === "GET") {
          await verifyAndClaimGrokRequest({
            secret: grokLeaseExtendConfig(env).grokSecret,
            timestampHeader: req.headers[GROK_TIMESTAMP_HEADER],
            signatureHeader: req.headers[GROK_SIGNATURE_HEADER],
            method: "GET",
            path: `${url.pathname}${url.search}`,
            rawBody: "",
          });
          const query = parseGrokLeaseExtendQuery(url.searchParams);
          const data = await grokLeaseExtend.read(query);
          json(res, 200, { version: 1, route: url.pathname, state: "ok", data }, requestId, allowedOrigin);
          return;
        }
        if (req.method !== "POST") {
          json(res, 405, errorBody("METHOD_NOT_ALLOWED"), requestId, allowedOrigin);
          return;
        }
        if (url.search || !/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) {
          throw new ProviderError("LEASE_EXTEND_BODY_INVALID", 400);
        }
        const rawBody = await readRawBody(req, 8192);
        await verifyAndClaimGrokRequest({
          secret: grokLeaseExtendConfig(env).grokSecret,
          timestampHeader: req.headers[GROK_TIMESTAMP_HEADER],
          signatureHeader: req.headers[GROK_SIGNATURE_HEADER],
          method: "POST",
          path: url.pathname,
          rawBody,
        });
        let parsed;
        try { parsed = JSON.parse(rawBody); }
        catch { throw new ProviderError("LEASE_EXTEND_BODY_INVALID", 400); }
        const body = parseGrokLeaseExtendBody(parsed);
        const data = body.preview ? await grokLeaseExtend.preview(body) : await grokLeaseExtend.extend(body);
        const rejected = data.refused === true || data.status === "rejected";
        json(res, rejected ? 409 : 200, {
          version: 1,
          route: url.pathname,
          state: rejected ? "rejected" : "ok",
          ...(rejected ? { reason: data.errorCode ?? "LEASE_EXTEND_COST_UNAPPROVED" } : {}),
          data,
        }, requestId, allowedOrigin);
      } catch (error) {
        const resolved = automationRouteErrorResponse(error, {
          defaultCode: "LEASE_EXTEND_FAILED",
          internalCode: "LEASE_EXTEND_INTERNAL",
          logEvent: "grok_lease_extend_route_error",
        });
        if (resolved.log) console.error(JSON.stringify(resolved.log));
        json(res, resolved.status, errorBody(resolved.code), requestId, allowedOrigin);
      }
      return;
    }

    if (url.pathname === EARNINGS_DAILY_ROUTE) {
      const secret = uloReplyConfig.grokSecret;
      const signPath = `${url.pathname}${url.search}`;
      try {
        if (req.method !== "GET") {
          json(res, 405, errorBody("METHOD_NOT_ALLOWED"), requestId, allowedOrigin);
          return;
        }
        const keys = [...url.searchParams.keys()];
        const allowedKeys = new Set(["tenantId", "date", "tz"]);
        if (!url.searchParams.get("tenantId") || url.searchParams.getAll("tenantId").length !== 1) {
          throw new ProviderError("EARNINGS_DAILY_REQUEST_INVALID", 400);
        }
        if (keys.some(key => !allowedKeys.has(key)) || keys.some(key => url.searchParams.getAll(key).length > 1)) {
          throw new ProviderError("EARNINGS_DAILY_REQUEST_INVALID", 400);
        }
        await verifyAndClaimGrokRequest({
          secret,
          timestampHeader: req.headers[GROK_TIMESTAMP_HEADER],
          signatureHeader: req.headers[GROK_SIGNATURE_HEADER],
          method: "GET",
          path: signPath,
          rawBody: "",
        });
        const tenantId = assertGrokTenantId(url.searchParams.get("tenantId"));
        const date = url.searchParams.has("date") ? url.searchParams.get("date") : undefined;
        const tz = url.searchParams.get("tz") ?? EARNINGS_DAILY_DEFAULT_TIME_ZONE;
        const result = await earningsDailyAutomation.readDaily({ tenantId, date, tz });
        json(res, 200, {
          version: 1,
          route: url.pathname,
          state: result.state,
          ...(result.reason ? { reason: result.reason } : {}),
          data: result.data,
        }, requestId, allowedOrigin);
      } catch (error) {
        const resolved = automationRouteErrorResponse(error, {
          defaultCode: "EARNINGS_DAILY_FAILED",
          internalCode: "EARNINGS_DAILY_INTERNAL",
          logEvent: "earnings_daily_route_error",
        });
        if (resolved.log) console.error(JSON.stringify(resolved.log));
        json(res, resolved.status, errorBody(resolved.code), requestId, allowedOrigin);
      }
      return;
    }

    if (ULO_REPLY_ROUTES.has(url.pathname)) {
      if (!uloReplyAutomation) {
        json(res, 503, errorBody("ULO_REPLY_UNAVAILABLE"), requestId, allowedOrigin);
        return;
      }
      const secret = uloReplyConfig.grokSecret;
      const signPath = `${url.pathname}${url.search}`;
      try {
        if (url.pathname === ULO_REPLY_PENDING_ROUTE) {
          if (req.method !== "GET") {
            json(res, 405, errorBody("METHOD_NOT_ALLOWED"), requestId, allowedOrigin);
            return;
          }
          if (url.searchParams.size !== 1 || url.searchParams.getAll("tenantId").length !== 1) throw new ProviderError("ULO_REPLY_REQUEST_INVALID", 400);
          await verifyAndClaimGrokRequest({
            secret,
            timestampHeader: req.headers[GROK_TIMESTAMP_HEADER],
            signatureHeader: req.headers[GROK_SIGNATURE_HEADER],
            method: "GET",
            path: signPath,
            rawBody: "",
          });
          const tenantId = assertGrokTenantId(url.searchParams.get("tenantId"));
          const data = await uloReplyAutomation.listPendingPublic({ tenantId });
          json(res, 200, { version: 1, route: url.pathname, state: "ok", data }, requestId, allowedOrigin);
          return;
        }
        if (url.pathname === ULO_REPLY_QUEUE_ROUTE) {
          if (req.method !== "GET") {
            json(res, 405, errorBody("METHOD_NOT_ALLOWED"), requestId, allowedOrigin);
            return;
          }
          if (url.searchParams.size !== 2 || url.searchParams.getAll("tenantId").length !== 1 || url.searchParams.getAll("queueId").length !== 1) throw new ProviderError("ULO_REPLY_REQUEST_INVALID", 400);
          await verifyAndClaimGrokRequest({
            secret,
            timestampHeader: req.headers[GROK_TIMESTAMP_HEADER],
            signatureHeader: req.headers[GROK_SIGNATURE_HEADER],
            method: "GET",
            path: signPath,
            rawBody: "",
          });
          const tenantId = assertGrokTenantId(url.searchParams.get("tenantId"));
          const data = await uloReplyAutomation.queueStatusPublic({ tenantId, queueId: url.searchParams.get("queueId") });
          json(res, 200, { version: 1, route: url.pathname, state: "ok", data }, requestId, allowedOrigin);
          return;
        }
        if (url.pathname === ULO_REPLY_REOPEN_ROUTE) {
          if (req.method !== "POST") {
            json(res, 405, errorBody("METHOD_NOT_ALLOWED"), requestId, allowedOrigin);
            return;
          }
          if (url.search || !/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw new ProviderError("ULO_REPLY_BODY_INVALID", 400);
          const rawBody = await readRawBody(req, ULO_REPLY_MAX_BODY_BYTES);
          await verifyAndClaimGrokRequest({
            secret,
            timestampHeader: req.headers[GROK_TIMESTAMP_HEADER],
            signatureHeader: req.headers[GROK_SIGNATURE_HEADER],
            method: "POST",
            path: signPath,
            rawBody,
          });
          let body;
          try { body = JSON.parse(rawBody); }
          catch { throw new ProviderError("ULO_REPLY_BODY_INVALID", 400); }
          if (!body || typeof body !== "object" || Array.isArray(body)
            || Object.keys(body).some(key => !["tenantId", "queueId"].includes(key))) throw new ProviderError("ULO_REPLY_BODY_INVALID", 400);
          const tenantId = assertGrokTenantId(body.tenantId);
          const data = await uloReplyAutomation.reopenSupersededPublic({ tenantId, queueId: body.queueId });
          json(res, 200, { version: 1, route: url.pathname, state: "ok", data }, requestId, allowedOrigin);
          return;
        }
        if (url.pathname === ULO_REPLY_RESOLVE_ROUTE) {
          if (req.method !== "GET") {
            json(res, 405, errorBody("METHOD_NOT_ALLOWED"), requestId, allowedOrigin);
            return;
          }
          const queryKeys = [...url.searchParams.keys()];
          if (url.searchParams.size !== 2 || url.searchParams.getAll("tenantId").length !== 1
            || queryKeys.some(key => !["tenantId", "q", "query"].includes(key))
            || (url.searchParams.has("q") && url.searchParams.has("query"))) throw new ProviderError("ULO_REPLY_REQUEST_INVALID", 400);
          await verifyAndClaimGrokRequest({
            secret,
            timestampHeader: req.headers[GROK_TIMESTAMP_HEADER],
            signatureHeader: req.headers[GROK_SIGNATURE_HEADER],
            method: "GET",
            path: signPath,
            rawBody: "",
          });
          const tenantId = assertGrokTenantId(url.searchParams.get("tenantId"));
          const query = url.searchParams.get("q") ?? url.searchParams.get("query");
          const data = await uloReplyAutomation.resolveConversationPublic({ tenantId, query });
          json(res, 200, { version: 1, route: url.pathname, state: "ok", data }, requestId, allowedOrigin);
          return;
        }
        if (url.pathname === ULO_REPLY_COMPOSE_ROUTE) {
          if (req.method !== "POST") {
            json(res, 405, errorBody("METHOD_NOT_ALLOWED"), requestId, allowedOrigin);
            return;
          }
          const rawBody = await readRawBody(req, ULO_REPLY_MAX_BODY_BYTES);
          await verifyAndClaimGrokRequest({
            secret,
            timestampHeader: req.headers[GROK_TIMESTAMP_HEADER],
            signatureHeader: req.headers[GROK_SIGNATURE_HEADER],
            method: "POST",
            path: signPath,
            rawBody,
          });
          let body;
          try {
            body = JSON.parse(rawBody);
          } catch {
            throw new ProviderError("ULO_REPLY_BODY_INVALID", 400);
          }
          if (!body || typeof body !== "object" || Array.isArray(body)
            || Object.keys(body).some(key => !["tenantId", "body", "conversationId", "licenseId", "licenseAlias"].includes(key))) throw new ProviderError("ULO_REPLY_BODY_INVALID", 400);
          const tenantId = assertGrokTenantId(body.tenantId);
          const result = await uloReplyAutomation.composeManualPublic({ tenantId, body });
          json(res, 200, { version: 1, route: url.pathname, state: "ok", data: result }, requestId, allowedOrigin);
          return;
        }
      } catch (error) {
        const resolved = automationRouteErrorResponse(error, {
          defaultCode: "ULO_REPLY_FAILED",
          internalCode: "ULO_REPLY_INTERNAL",
          logEvent: "ulo_reply_route_error",
        });
        if (resolved.log) console.error(JSON.stringify(resolved.log));
        json(res, resolved.status, errorBody(resolved.code), requestId, allowedOrigin);
      }
      return;
    }

    if (url.pathname === GROK_BROADCAST_SEND_ROUTE) {
      if (!grokBroadcastAutomation) {
        json(res, 503, errorBody("GROK_BROADCAST_UNAVAILABLE"), requestId, allowedOrigin);
        return;
      }
      try {
        if (req.method !== "POST") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
        const signedSend = req.headers[GROK_SIGNATURE_HEADER] !== undefined || req.headers[GROK_TIMESTAMP_HEADER] !== undefined;
        if (signedSend) {
          if (url.search || !/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) {
            throw new ProviderError("GROK_BROADCAST_BODY_INVALID", 400);
          }
          const rawBody = await readRawBody(req, ULO_REPLY_MAX_BODY_BYTES);
          await verifyAndClaimGrokRequest({
            secret: grokBroadcastConfig.grokSecret,
            timestampHeader: req.headers[GROK_TIMESTAMP_HEADER],
            signatureHeader: req.headers[GROK_SIGNATURE_HEADER],
            method: "POST",
            path: url.pathname,
            rawBody,
          });
          let body;
          try { body = JSON.parse(rawBody); }
          catch { throw new ProviderError("GROK_BROADCAST_BODY_INVALID", 400); }
          if (!body || typeof body !== "object" || Array.isArray(body)) throw new ProviderError("GROK_BROADCAST_BODY_INVALID", 400);
          const tenantId = assertGrokTenantId(body.tenantId);
          if (typeof body.draftId !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(body.draftId)) throw new ProviderError("GROK_BROADCAST_DRAFT_INVALID", 400);
          const result = await grokBroadcastAutomation.sendDraft({
            tenantId,
            draftId: body.draftId,
            confirm: body.confirm,
            hmacAuthorized: true,
          });
          json(res, 200, { version: 1, route: url.pathname, state: "ok", data: result }, requestId, allowedOrigin);
          return;
        }
        if (!hostOrigin || requestOrigin !== hostOrigin || req.headers["sec-fetch-site"] === "cross-site") {
          throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
        }
        if (url.search || !/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) {
          throw new ProviderError("GROK_BROADCAST_BODY_INVALID", 400);
        }
        const body = await readJsonBody(req, ULO_REPLY_MAX_BODY_BYTES);
        if (!body || typeof body !== "object" || Array.isArray(body)
          || Object.keys(body).some(key => !["draftId", "confirm"].includes(key))
          || typeof body.draftId !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(body.draftId)
          || body.confirm !== true) {
          throw new ProviderError("GROK_BROADCAST_BODY_INVALID", 400);
        }
        const session = await walletSessions.requireSession(sessionContext);
        assertTenantOwner(session);
        const result = await grokBroadcastAutomation.sendDraft({
          tenantId: session.tenantId,
          draftId: body.draftId,
          confirm: body.confirm,
          ownerApproval: {
            tenantId: session.tenantId,
            assertCurrent: async () => {
              await walletSessions.assertCurrentSession(sessionContext, session);
              assertTenantOwner(session);
            },
          },
        });
        await walletSessions.assertCurrentSession(sessionContext, session);
        assertTenantOwner(session);
        json(res, 200, { version: 1, route: url.pathname, state: "ok", data: result }, requestId, allowedOrigin);
      } catch (error) {
        const resolved = automationRouteErrorResponse(error, {
          defaultCode: "GROK_BROADCAST_FAILED",
          internalCode: "GROK_BROADCAST_INTERNAL",
          logEvent: "grok_broadcast_route_error",
        });
        if (resolved.log) console.error(JSON.stringify(resolved.log));
        json(res, resolved.status, errorBody(resolved.code), requestId, allowedOrigin);
      }
      return;
    }

    if ([GROK_BULK_STALE_REPORT_ROUTE, GROK_BULK_STALE_REPORT_STATUS_ROUTE, GROK_BULK_STALE_REPORT_RESULTS_ROUTE].includes(url.pathname)) {
      try {
        const advance = url.pathname === GROK_BULK_STALE_REPORT_ROUTE;
        const results = url.pathname === GROK_BULK_STALE_REPORT_RESULTS_ROUTE;
        const method = advance ? "POST" : "GET";
        if (req.method !== method) throw new ProviderError("METHOD_NOT_ALLOWED", 405);
        if (advance && (url.search || !/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? ""))) {
          throw new ProviderError("GROK_BULK_STALE_REPORT_REQUEST_INVALID", 400);
        }
        const rawBody = advance ? await readRawBody(req, 1024) : "";
        await verifyAndClaimGrokRequest({
          secret: grokBroadcastConfig.grokSecret,
          timestampHeader: req.headers[GROK_TIMESTAMP_HEADER],
          signatureHeader: req.headers[GROK_SIGNATURE_HEADER],
          method,
          path: `${url.pathname}${url.search}`,
          rawBody,
        });
        if (advance) {
          let body;
          try { body = JSON.parse(rawBody); }
          catch { throw new ProviderError("GROK_BULK_STALE_REPORT_REQUEST_INVALID", 400); }
          const data = await grokBulkStaleLeaseReport.advance(parseBulkStaleReportRequest(body));
          if (data.retry_after_ms > 0) res.setHeader("retry-after", String(Math.ceil(data.retry_after_ms / 1000)));
          json(res, data.status === "complete" ? 200 : 202, data, requestId, allowedOrigin);
        } else {
          const input = parseBulkStaleReportQuery(url.searchParams, { results });
          const data = await grokBulkStaleLeaseReport.read(input, results);
          if (input.format === "csv") {
            res.statusCode = 200;
            res.setHeader("content-type", "text/csv; charset=utf-8");
            res.setHeader("content-disposition", `attachment; filename="bulk-stale-${input.runId}.csv"`);
            res.setHeader("cache-control", "no-store");
            res.setHeader("x-content-type-options", "nosniff");
            res.setHeader("x-request-id", requestId);
            res.end(bulkStaleReportCsv(data.items));
          } else {
            json(res, 200, data, requestId, allowedOrigin);
          }
        }
      } catch (error) {
        const resolved = automationRouteErrorResponse(error, {
          defaultCode: "GROK_BULK_STALE_REPORT_FAILED",
          internalCode: "GROK_BULK_STALE_REPORT_INTERNAL",
          logEvent: "grok_bulk_stale_report_route_error",
        });
        if (resolved.log) console.error(JSON.stringify({ event: resolved.log.event, requestId }));
        json(res, resolved.status, errorBody(resolved.code), requestId, allowedOrigin);
      }
      return;
    }

    if (url.pathname === GROK_STALE_REPORT_ROUTE) {
      try {
        if (req.method !== "GET") {
          json(res, 405, errorBody("METHOD_NOT_ALLOWED"), requestId, allowedOrigin);
          return;
        }
        if (!staleReportQueryShapeValid(url.searchParams)) throw new ProviderError("GROK_STALE_REPORT_REQUEST_INVALID", 400);
        await verifyAndClaimGrokRequest({
          secret: grokBroadcastConfig.grokSecret,
          timestampHeader: req.headers[GROK_TIMESTAMP_HEADER],
          signatureHeader: req.headers[GROK_SIGNATURE_HEADER],
          method: "GET",
          path: `${url.pathname}${url.search}`,
          rawBody: "",
        });
        const tenantId = assertGrokTenantId(url.searchParams.get("tenantId"));
        const data = await grokStaleLeaseReport.report({ tenantId, params: url.searchParams });
        json(res, 200, data, requestId, allowedOrigin);
      } catch (error) {
        const resolved = automationRouteErrorResponse(error, {
          defaultCode: "GROK_STALE_REPORT_FAILED",
          internalCode: "GROK_STALE_REPORT_INTERNAL",
          logEvent: "grok_stale_report_route_error",
        });
        if (resolved.log) console.error(JSON.stringify(resolved.log));
        json(res, resolved.status, errorBody(resolved.code), requestId, allowedOrigin);
      }
      return;
    }

    if (url.pathname === GROK_LICENSE_METRICS_ROUTE) {
      try {
        if (req.method !== "GET") {
          json(res, 405, errorBody("METHOD_NOT_ALLOWED"), requestId, allowedOrigin);
          return;
        }
        if (!licenseMetricsQueryShapeValid(url.searchParams)) throw new ProviderError("GROK_LICENSE_METRICS_REQUEST_INVALID", 400);
        await verifyAndClaimGrokRequest({
          secret: grokBroadcastConfig.grokSecret,
          timestampHeader: req.headers[GROK_TIMESTAMP_HEADER],
          signatureHeader: req.headers[GROK_SIGNATURE_HEADER],
          method: "GET",
          path: `${url.pathname}${url.search}`,
          rawBody: "",
        });
        const tenantId = assertGrokTenantId(url.searchParams.get("tenantId"));
        const data = await grokLicenseMetrics.metrics({ tenantId, params: url.searchParams });
        json(res, 200, data, requestId, allowedOrigin);
      } catch (error) {
        const resolved = automationRouteErrorResponse(error, {
          defaultCode: "GROK_LICENSE_METRICS_FAILED",
          internalCode: "GROK_LICENSE_METRICS_INTERNAL",
          logEvent: "grok_license_metrics_route_error",
        });
        if (resolved.log) console.error(JSON.stringify(resolved.log));
        json(res, resolved.status, errorBody(resolved.code), requestId, allowedOrigin);
      }
      return;
    }

    if (url.pathname === GROK_STALE_REVOKE_DRY_RUN_ROUTE || url.pathname === GROK_STALE_REVOKE_EXECUTE_ROUTE) {
      const executeRoute = url.pathname === GROK_STALE_REVOKE_EXECUTE_ROUTE;
      try {
        if (req.method !== "POST") {
          json(res, 405, errorBody("METHOD_NOT_ALLOWED"), requestId, allowedOrigin);
          return;
        }
        if (url.search || !/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) {
          throw new ProviderError("GROK_STALE_REVOKE_REQUEST_INVALID", 400);
        }
        const rawBody = await readRawBody(req, GROK_STALE_REVOKE_MAX_BODY_BYTES);
        await verifyAndClaimGrokRequest({
          secret: grokBroadcastConfig.grokSecret,
          timestampHeader: req.headers[GROK_TIMESTAMP_HEADER],
          signatureHeader: req.headers[GROK_SIGNATURE_HEADER],
          method: "POST",
          path: url.pathname,
          rawBody,
        });
        let parsed;
        try { parsed = JSON.parse(rawBody); }
        catch { throw new ProviderError("GROK_STALE_REVOKE_REQUEST_INVALID", 400); }
        const data = executeRoute
          ? await grokStaleLeaseRevoke.execute(parseStaleRevokeExecuteBody(parsed))
          : await grokStaleLeaseRevoke.dryRun(parseStaleRevokeDryRunBody(parsed));
        json(res, 200, data, requestId, allowedOrigin);
      } catch (error) {
        const resolved = automationRouteErrorResponse(error, {
          defaultCode: "GROK_STALE_REVOKE_FAILED",
          internalCode: "GROK_STALE_REVOKE_INTERNAL",
          logEvent: executeRoute ? "grok_stale_revoke_execute_route_error" : "grok_stale_revoke_dry_run_route_error",
        });
        if (resolved.log) console.error(JSON.stringify(resolved.log));
        json(res, resolved.status, errorBody(resolved.code), requestId, allowedOrigin);
      }
      return;
    }

    if (GROK_BROADCAST_ROUTES.has(url.pathname)) {
      if (!grokBroadcastAutomation) {
        json(res, 503, errorBody("GROK_BROADCAST_UNAVAILABLE"), requestId, allowedOrigin);
        return;
      }
      const secret = grokBroadcastConfig.grokSecret;
      const signPath = `${url.pathname}${url.search}`;
      try {
        if (url.pathname === GROK_BROADCAST_AUDIENCE_ROUTE) {
          if (req.method !== "GET") {
            json(res, 405, errorBody("METHOD_NOT_ALLOWED"), requestId, allowedOrigin);
            return;
          }
          if (url.searchParams.size !== 1 || url.searchParams.getAll("tenantId").length !== 1) throw new ProviderError("GROK_BROADCAST_REQUEST_INVALID", 400);
          await verifyAndClaimGrokRequest({
            secret,
            timestampHeader: req.headers[GROK_TIMESTAMP_HEADER],
            signatureHeader: req.headers[GROK_SIGNATURE_HEADER],
            method: "GET",
            path: signPath,
            rawBody: "",
          });
          const tenantId = assertGrokTenantId(url.searchParams.get("tenantId"));
          const data = await grokBroadcastAutomation.listAudiences({ tenantId, hmacAuthorized: true });
          json(res, 200, { version: 1, route: url.pathname, state: "ok", data }, requestId, allowedOrigin);
          return;
        }
        if (url.pathname === GROK_BROADCAST_STATUS_ROUTE) {
          if (req.method !== "GET") {
            json(res, 405, errorBody("METHOD_NOT_ALLOWED"), requestId, allowedOrigin);
            return;
          }
          if (url.searchParams.size !== 2 || url.searchParams.getAll("tenantId").length !== 1 || url.searchParams.getAll("draftId").length !== 1) throw new ProviderError("GROK_BROADCAST_REQUEST_INVALID", 400);
          await verifyAndClaimGrokRequest({
            secret,
            timestampHeader: req.headers[GROK_TIMESTAMP_HEADER],
            signatureHeader: req.headers[GROK_SIGNATURE_HEADER],
            method: "GET",
            path: signPath,
            rawBody: "",
          });
          const tenantId = assertGrokTenantId(url.searchParams.get("tenantId"));
          const draftId = url.searchParams.get("draftId");
          if (typeof draftId !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(draftId)) throw new ProviderError("GROK_BROADCAST_DRAFT_INVALID", 400);
          const data = await grokBroadcastAutomation.draftStatus({ tenantId, draftId, hmacAuthorized: true });
          json(res, 200, { version: 1, route: url.pathname, state: "ok", data }, requestId, allowedOrigin);
          return;
        }
        if (url.pathname === GROK_BROADCAST_CREATE_ROUTE) {
          if (req.method !== "POST") {
            json(res, 405, errorBody("METHOD_NOT_ALLOWED"), requestId, allowedOrigin);
            return;
          }
          const rawBody = await readRawBody(req, ULO_REPLY_MAX_BODY_BYTES);
          await verifyAndClaimGrokRequest({
            secret,
            timestampHeader: req.headers[GROK_TIMESTAMP_HEADER],
            signatureHeader: req.headers[GROK_SIGNATURE_HEADER],
            method: "POST",
            path: signPath,
            rawBody,
          });
          let body;
          try {
            body = JSON.parse(rawBody);
          } catch {
            throw new ProviderError("GROK_BROADCAST_BODY_INVALID", 400);
          }
          if (!body || typeof body !== "object" || Array.isArray(body)
            || Object.keys(body).some(key => !["tenantId", "audience", "body"].includes(key))) throw new ProviderError("GROK_BROADCAST_BODY_INVALID", 400);
          const tenantId = assertGrokTenantId(body.tenantId);
          if (typeof body.audience !== "string" || !body.audience) throw new ProviderError("GROK_BROADCAST_AUDIENCE_INVALID", 400);
          if (typeof body.body !== "string" || !body.body.trim()) throw new ProviderError("GROK_BROADCAST_BODY_INVALID", 400);
          const data = await grokBroadcastAutomation.createDraft({ tenantId, audience: body.audience, body: body.body, hmacAuthorized: true });
          json(res, 200, { version: 1, route: url.pathname, state: "ok", data }, requestId, allowedOrigin);
          return;
        }
      } catch (error) {
        const resolved = automationRouteErrorResponse(error, {
          defaultCode: "GROK_BROADCAST_FAILED",
          internalCode: "GROK_BROADCAST_INTERNAL",
          logEvent: "grok_broadcast_route_error",
        });
        if (resolved.log) console.error(JSON.stringify(resolved.log));
        json(res, resolved.status, errorBody(resolved.code), requestId, allowedOrigin);
      }
      return;
    }

    const localAuthRoute = LOCAL_AUTH_ROUTES[url.pathname];
    if (localAuthRoute) {
      if (!runtimeConfig.localAuthEnabled) {
        json(res, 404, errorBody("LOCAL_AUTH_DISABLED"), requestId, allowedOrigin);
        return;
      }
      if (req.method !== localAuthRoute.method) {
        json(res, 405, errorBody("METHOD_NOT_ALLOWED"), requestId, allowedOrigin);
        return;
      }
      if (localAuthRoute.originRequired && (!requestOrigin || !allowedOrigin)) {
        json(res, 403, errorBody("LOCAL_AUTH_ORIGIN_REQUIRED"), requestId, allowedOrigin);
        return;
      }

      try {
        if (url.pathname === "/api/dev-auth/challenge") {
          const body = await readJsonBody(req, LOCAL_AUTH_MAX_BODY_BYTES);
          const challenge = localAuthBroker.challenge({ origin: requestOrigin, address: body.address, chainId: body.chainId });
          json(res, 200, { version: 1, ok: true, challenge }, requestId, allowedOrigin);
        } else if (url.pathname === "/api/dev-auth/verify") {
          const body = await readJsonBody(req, LOCAL_AUTH_MAX_BODY_BYTES);
          const verified = await localAuthBroker.verify({ origin: requestOrigin, message: body.message, signature: body.signature });
          res.setHeader("set-cookie", verified.setCookie);
          json(res, 200, {
            version: 1,
            ok: true,
            authenticated: verified.authenticated,
            chainId: verified.chainId,
            expiresAt: verified.expiresAt,
            subjectBound: verified.subjectBound,
          }, requestId, allowedOrigin);
        } else if (url.pathname === "/api/dev-auth/session") {
          const session = localAuthBroker.session({ origin: requestOrigin, cookieHeader: req.headers.cookie });
          json(res, 200, { version: 1, ok: true, ...session }, requestId, allowedOrigin);
        } else if (url.pathname === "/api/dev-auth/logout") {
          const loggedOut = localAuthBroker.logout({ origin: requestOrigin, cookieHeader: req.headers.cookie });
          res.setHeader("set-cookie", loggedOut.clearCookie);
          json(res, 200, { version: 1, ok: true, loggedOut: loggedOut.loggedOut }, requestId, allowedOrigin);
        }
      } catch (error) {
        const status = error instanceof LocalAuthError ? error.status : 400;
        const code = error instanceof LocalAuthError ? error.code : "LOCAL_AUTH_FAILED";
        json(res, status, errorBody(code), requestId, allowedOrigin);
      }
      return;
    }

    if (ALIAS_ROUTES.has(url.pathname)) {
      try {
        if (runtimeConfig.mode !== "live") throw new ProviderError("LIVE_MODE_REQUIRED", 503);
        if (req.method !== "POST") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
        if (!hostOrigin || requestOrigin !== hostOrigin || req.headers["sec-fetch-site"] === "cross-site") throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
        if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw new ProviderError("JSON_CONTENT_TYPE_REQUIRED", 415);
        if ([...url.searchParams.keys()].length) throw new ProviderError("ALIAS_REQUEST_INVALID", 400);
        const body = await readJsonBody(req, 2048);
        const result = await aliasCommands.run(url.pathname, sessionContext, body);
        json(res, 200, { version: 1, ok: true, ...result }, requestId, allowedOrigin);
      } catch (error) {
        json(res, error.status ?? 502, errorBody(error.code ?? "ALIAS_REQUEST_FAILED"), requestId, allowedOrigin);
      }
      return;
    }

    if (url.pathname === LICENSE_EVALUATE_ROUTE || LICENSE_GROUP_ROUTES.has(url.pathname)) {
      try {
        if (runtimeConfig.mode !== "live") throw new ProviderError("LIVE_MODE_REQUIRED", 503);
        if (req.method !== "POST") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
        if (!hostOrigin || requestOrigin !== hostOrigin || req.headers["sec-fetch-site"] === "cross-site") throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
        if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw new ProviderError("JSON_CONTENT_TYPE_REQUIRED", 415);
        if ([...url.searchParams.keys()].length) throw new ProviderError("LICENSE_ACTION_REQUEST_INVALID", 400);
        const body = await readJsonBody(req, 16384);
        const result = url.pathname === LICENSE_EVALUATE_ROUTE
          ? await licenseEvaluator.run(sessionContext, body)
          : await licenseGroupCommands.run(url.pathname, sessionContext, body);
        json(res, 200, { version: 1, ok: true, ...result }, requestId, allowedOrigin);
      } catch (error) {
        json(res, error.status ?? 502, errorBody(error.code ?? "LICENSE_ACTION_REQUEST_FAILED"), requestId, allowedOrigin);
      }
      return;
    }

    if (url.pathname === INTEGRATION_TOKENS_ROUTE || url.pathname === INTEGRATION_TOKENS_REVOKE_ROUTE) {
      try {
        if (!hostOrigin || (requestOrigin && requestOrigin !== hostOrigin) || req.headers["sec-fetch-site"] === "cross-site") throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
        if (fixtureRequest) {
          if (url.pathname === INTEGRATION_TOKENS_ROUTE && req.method === "GET") {
            json(res, 200, { version: 1, route: url.pathname, state: "ok", data: { tokens: [] } }, requestId, allowedOrigin);
          } else if (req.method !== "POST") {
            throw new ProviderError("METHOD_NOT_ALLOWED", 405);
          } else {
            throw new ProviderError("LIVE_MODE_REQUIRED", 503);
          }
          return;
        }
        const session = await walletSessions.requireSession(sessionContext);
        if (typeof session?.tenantId !== "string" || !/^acct_[A-Za-z0-9_-]{32,64}$/.test(session.tenantId)) throw new ProviderError("SIGN_IN_REQUIRED", 401);
        if (url.pathname === INTEGRATION_TOKENS_ROUTE && req.method === "GET") {
          json(res, 200, { version: 1, route: url.pathname, state: "ok", data: { tokens: await earlyMatch.list(session.tenantId) } }, requestId, allowedOrigin);
        } else if (req.method !== "POST") {
          throw new ProviderError("METHOD_NOT_ALLOWED", 405);
        } else {
          if (requestOrigin !== hostOrigin) throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
          if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw new ProviderError("JSON_CONTENT_TYPE_REQUIRED", 415);
          const body = await readJsonBody(req, 4096);
          const data = url.pathname === INTEGRATION_TOKENS_REVOKE_ROUTE
            ? await earlyMatch.revoke(session.tenantId, body?.id)
            : await earlyMatch.create(session.tenantId, body?.label);
          json(res, 200, { version: 1, route: url.pathname, state: "ok", data }, requestId, allowedOrigin);
        }
      } catch (error) {
        const status = Number.isInteger(error?.status) ? error.status : 502;
        const code = typeof error?.code === "string" && /^[A-Z0-9_]{1,64}$/.test(error.code) ? error.code : "INTEGRATION_TOKEN_REQUEST_FAILED";
        if (status >= 500) console.error(JSON.stringify({ event: "integration_token_request_failed", code, status }));
        json(res, status, errorBody(code), requestId, allowedOrigin);
      }
      return;
    }

    if (url.pathname === ACCOUNT_SETTINGS_ROUTE) {
      try {
        if (runtimeConfig.mode !== "live" || fixtureRequest) throw new ProviderError("LIVE_MODE_REQUIRED", 503);
        if (req.method !== "POST") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
        if (!hostOrigin || requestOrigin !== hostOrigin || req.headers["sec-fetch-site"] === "cross-site") throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
        if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw new ProviderError("JSON_CONTENT_TYPE_REQUIRED", 415);
        if ([...url.searchParams.keys()].length) throw new ProviderError("ACCOUNT_SETTINGS_REQUEST_INVALID", 400);
        const result = await accountSettings.save(sessionContext, await readJsonBody(req, 4096));
        json(res, 200, { version: 1, route: ACCOUNT_SETTINGS_ROUTE, state: "ok", data: result, sources: [] }, requestId, allowedOrigin);
      } catch (error) {
        json(res, error.status ?? 502, errorBody(error.code ?? "ACCOUNT_SETTINGS_SAVE_FAILED"), requestId, allowedOrigin);
      }
      return;
    }

    if (url.pathname === LEASE_ACTION_PREVIEW_ROUTE || url.pathname === LEASE_ACTION_CONFIRM_ROUTE) {
      try {
        if (runtimeConfig.mode !== "live") throw new ProviderError("LIVE_MODE_REQUIRED", 503);
        if (req.method !== "POST") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
        if (!hostOrigin || requestOrigin !== hostOrigin || req.headers["sec-fetch-site"] === "cross-site") throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
        if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw new ProviderError("JSON_CONTENT_TYPE_REQUIRED", 415);
        if ([...url.searchParams.keys()].length) throw new ProviderError("LEASE_ACTION_REQUEST_INVALID", 400);
        const body = await readJsonBody(req, 4096);
        const result = url.pathname === LEASE_ACTION_PREVIEW_ROUTE
          ? await leaseActionPreviews.run(sessionContext, body)
          : await leaseActionPreviews.confirm(sessionContext, body);
        json(res, 200, { version: 1, ok: true, ...result }, requestId, allowedOrigin);
      } catch (error) {
        json(res, error.status ?? 502, errorBody(error.code ?? "LEASE_ACTION_PREVIEW_FAILED"), requestId, allowedOrigin);
      }
      return;
    }

    if (url.pathname === MESSAGE_INBOX_ROUTE) {
      try {
        if (req.method !== "GET") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
        if ((!fixtureRequest && (!hostOrigin || (requestOrigin && requestOrigin !== hostOrigin))) || req.headers["sec-fetch-site"] === "cross-site") throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
        if (fixtureRequest && !demoSessionForRequest) throw new ProviderError("DEMO_SESSION_REQUIRED", 503);
        if (!fixtureRequest && runtimeConfig.mode !== "live") throw new ProviderError("LIVE_MODE_REQUIRED", 503);
        const session = fixtureRequest ? fixtureSession : await walletSessions.requireSession(sessionContext);
        if (!fixtureRequest) authorizeAccount(session, "account.read");
        const query = parseInboxQuery(url.searchParams);
        const data = fixtureRequest
          ? fixtureInboxPage(isPublicDemoContext(sessionContext) ? demoFixture.messaging : authenticatedFixture.messaging.map(row => ({
            ...row, id: "fixture-conversation-1", licenseId: FIXTURE_MESSAGING_LICENSE_ID,
            lastMessageAt: new Date(Date.now() - 3600000).toISOString(), lastMessageBody: "Synthetic recent conversation",
          })), session, query)
          : await readInboxPage(providerRequest, session, query);
        if (!fixtureRequest && await walletSessions.requireSession(sessionContext) !== session) throw new ProviderError("SIGN_IN_REQUIRED", 401);
        json(res, 200, { version: 1, route: MESSAGE_INBOX_ROUTE, state: "ok", data, sources: [{ id: "messaging.conversations", state: "ok" }] }, requestId, allowedOrigin);
      } catch (error) {
        json(res, error.status ?? 502, errorBody(error.code ?? "MESSAGE_INBOX_READ_FAILED"), requestId, allowedOrigin);
      }
      return;
    }

    if (url.pathname === COMMUNITY_ROUTE || url.pathname === COMMUNITY_ROUTE + '/audience' || url.pathname === COMMUNITY_ROUTE + '/summary' || url.pathname === COMMUNITY_ROUTE + '/activation') {
      try {
        if (runtimeConfig.mode !== 'live' || fixtureRequest) throw new ProviderError('LIVE_MODE_REQUIRED', 503);
        if (!hostOrigin || (requestOrigin && requestOrigin !== hostOrigin) || req.headers['sec-fetch-site'] === 'cross-site'
          || (req.method !== 'GET' && requestOrigin !== hostOrigin)) throw new ProviderError('AUTH_ORIGIN_REQUIRED', 403);
        const session = await walletSessions.requireSession(sessionContext);
        let data;
        if (url.pathname.endsWith('/activation')) {
          if (url.search) throw new ProviderError('COMMUNITY_REQUEST_INVALID',400);
          if(req.method==='GET') data=await communityDelivery.controlStatus(session);
          else if(req.method==='POST') {
            if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) throw new ProviderError('JSON_CONTENT_TYPE_REQUIRED',415);
            const body=await readJsonBody(req,8192);await flushStorage();
            data=await communityDelivery.control(session,body,{assertSession:()=>walletSessions.assertCurrentSession(sessionContext,session)});
          } else throw new ProviderError('METHOD_NOT_ALLOWED',405);
        } else if (url.pathname.endsWith('/summary')) {
          if (req.method !== 'GET') throw new ProviderError('METHOD_NOT_ALLOWED', 405);
          if (url.search) throw new ProviderError('COMMUNITY_REQUEST_INVALID', 400);
          data = await broadcastCommunity.summary(session);
        } else if (url.pathname.endsWith('/audience')) {
          if (req.method !== 'GET') throw new ProviderError('METHOD_NOT_ALLOWED', 405);
          if ([...url.searchParams.keys()].some(k => k !== 'cursor') || url.searchParams.getAll('cursor').length > 1) throw new ProviderError('COMMUNITY_CURSOR_INVALID', 400);
          data = await broadcastCommunity.readAudience(session, sessionContext, url.searchParams.get('cursor'));
        } else {
          if (url.search) throw new ProviderError('COMMUNITY_REQUEST_INVALID', 400);
          if (req.method === 'GET') data = {...await broadcastCommunity.status(session),generationAvailable:false,executorAvailable:communityExecutor.enabled};
          else if (req.method === 'POST') {
            if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) throw new ProviderError('JSON_CONTENT_TYPE_REQUIRED', 415);
            const body = await readJsonBody(req, 8192);
            await flushStorage();
            data = await broadcastCommunity.command(session, body, { assertSession: () => walletSessions.assertCurrentSession(sessionContext, session) });
          } else throw new ProviderError('METHOD_NOT_ALLOWED', 405);
        }
        if(url.pathname===COMMUNITY_ROUTE && data?.policy)data={...data,generationAvailable:false,executorAvailable:communityExecutor.enabled};
        walletSessions.assertCurrentSession(sessionContext, session);
        json(res, 200, { version: 1, ok: true, data }, requestId, allowedOrigin);
      } catch (error) {
        json(res, error.status ?? 503, errorBody(error.code ?? 'COMMUNITY_STORAGE_UNAVAILABLE'), requestId, allowedOrigin);
      }
      return;
    }

    if (url.pathname === KNOWLEDGE_ROUTE || url.pathname.startsWith(KNOWLEDGE_ROUTE + '/')) {
      try {
        if (runtimeConfig.mode !== 'live' || fixtureRequest) throw new ProviderError('LIVE_MODE_REQUIRED', 503);
        if (!hostOrigin || (requestOrigin && requestOrigin !== hostOrigin) || req.headers['sec-fetch-site'] === 'cross-site' || (req.method !== 'GET' && requestOrigin !== hostOrigin)) throw new ProviderError('AUTH_ORIGIN_REQUIRED', 403);
        if (url.search || !['GET','POST'].includes(req.method)) throw new ProviderError('KNOWLEDGE_COMMAND_INVALID', 400);
        const session = await walletSessions.requireSession(sessionContext);
        authorizeAccount(session, 'account.read');
        const assertSession = () => walletSessions.assertCurrentSession(sessionContext, session);
        let data;
        const suffix = url.pathname.slice(KNOWLEDGE_ROUTE.length);
        // The dedicated quick extraction route is unavailable in this release.
        // Reject before consuming JSON, decoding files or touching a provider.
        if (knowledgeTextOnly && suffix === '/process') throw new ProviderError('KNOWLEDGE_TEXT_ONLY',503);
        if(suffix==='/guides'||suffix.startsWith('/guides/')) {
          const match=/^\/guides(?:\/([-a-f0-9]{36})(?:\/(step|action|publish|preview|original|pages\/([1-9][0-9]?)))?)?$/.exec(suffix);
          if(!match)throw new ProviderError('GUIDE_COMMAND_INVALID',400);
          const [,jobId,command,pageNumber]=match;
          if(req.method==='GET'&&!jobId)data=await lunaGuides.status(session);
          else if(req.method==='GET'&&command==='original')data=await lunaGuides.original(session,jobId);
          else if(req.method==='GET'&&pageNumber)data=await lunaGuides.page(session,jobId,Number(pageNumber));
          else if(req.method==='POST') {
            if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']??''))throw new ProviderError('JSON_CONTENT_TYPE_REQUIRED',415);
            const body=await readJsonBody(req,!jobId?GUIDE_UPLOAD_MAX_BODY_BYTES:100000);await flushStorage();assertSession();
            if(!jobId)data=await lunaGuides.upload(session,body,{assertSession});
            else if(command==='step')data=await lunaGuides.step(session,jobId,{assertSession});
            else if(command==='action')data=await lunaGuides.action(session,{...body,jobId},{assertSession});
            else if(command==='publish')data=await lunaKnowledge.publishGuide(session,{...body,jobId},{assertSession});
            else if(command==='preview')data=await lunaGuides.preview(session,{...body,jobId});
            else throw new ProviderError('GUIDE_COMMAND_INVALID',400);
          }else throw new ProviderError('GUIDE_COMMAND_INVALID',400);
        }
        else if (req.method === 'GET' && !suffix) data = await lunaKnowledge.status(session);
        else if (req.method === 'GET' && /^\/images\/[-a-f0-9]{36}$/.test(suffix)) data = await lunaKnowledge.image(session, suffix.split('/')[2]);
        else if (req.method === 'POST' && ['', '/preview', '/process'].includes(suffix)) {
          if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) throw new ProviderError('JSON_CONTENT_TYPE_REQUIRED', 415);
          const body = await readJsonBody(req, 710000);
          await flushStorage(); assertSession();
          if (suffix === '/preview') data = await lunaKnowledge.preview(session, body);
          else if (suffix === '/process') { await lunaKnowledge.process(session, body.jobId, { assertSession }); data = await lunaKnowledge.status(session); }
          else {
            data = await lunaKnowledge.command(session, body, { assertSession });
            if (body.action === 'import') {
              const jobId = data.jobs[0]?.id;
              const work = lunaKnowledge.process(session, jobId, { assertSession }).catch(() => {});
              if (typeof req.waitUntil === 'function') req.waitUntil(work); else void work;
            }
          }
        } else throw new ProviderError('KNOWLEDGE_COMMAND_INVALID',400);
        assertSession(); json(res,200,{version:1,ok:true,route:KNOWLEDGE_ROUTE,data},requestId,allowedOrigin);
      } catch (error) { json(res,error.status ?? 503,errorBody(error.code ?? 'KNOWLEDGE_STORAGE_UNAVAILABLE'),requestId,allowedOrigin); }
      return;
    }
    if (url.pathname === LUNA_SETTINGS_ROUTE) {
      try {
        if (runtimeConfig.mode !== "live" || fixtureRequest) throw new ProviderError("LIVE_MODE_REQUIRED", 503);
        if (!hostOrigin || (requestOrigin && requestOrigin !== hostOrigin) || req.headers["sec-fetch-site"] === "cross-site"
          || (req.method !== "GET" && requestOrigin !== hostOrigin)) throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
        if (url.search) throw new ProviderError("LUNA_SETTINGS_INVALID", 400);
        if (!["GET", "POST"].includes(req.method)) throw new ProviderError("METHOD_NOT_ALLOWED", 405);
        const session = await walletSessions.requireSession(sessionContext);
        authorizeAccount(session, "account.read");
        let data;
        if (req.method === "POST") {
          if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw new ProviderError("JSON_CONTENT_TYPE_REQUIRED", 415);
          const body = await readJsonBody(req, 4096);
          await flushStorage();
          data = await lunaSettings.command(session, body, { assertSession: () => walletSessions.assertCurrentSession(sessionContext, session) });
        } else data = await lunaSettings.status(session);
        walletSessions.assertCurrentSession(sessionContext, session);
        json(res, 200, { version: 1, ok: true, route: LUNA_SETTINGS_ROUTE, data }, requestId, allowedOrigin);
      } catch (error) {
        // Provider error bodies and credential-bearing request bodies are never
        // reflected or logged. Only the stable public code crosses this boundary.
        json(res, error.status ?? 503, errorBody(error.code ?? "LUNA_STORAGE_UNAVAILABLE"), requestId, allowedOrigin);
      }
      return;
    }

    if (url.pathname === DASHBOARD_LAYOUTS_ROUTE) {
      try {
        if (!["GET", "POST"].includes(req.method)) throw new ProviderError("METHOD_NOT_ALLOWED", 405);
        if (url.search) throw new ProviderError("READ_QUERY_NOT_ALLOWED", 400);
        // Demo layouts stay in the individual browser, never in a shared demo tenant.
        if (fixtureRequest) throw new ProviderError("DASHBOARD_DEMO_LOCAL_ONLY", 403);
        if (runtimeConfig.mode !== "live") throw new ProviderError("LIVE_MODE_REQUIRED", 503);
        if (!hostOrigin || (requestOrigin && requestOrigin !== hostOrigin) || req.headers["sec-fetch-site"] === "cross-site") throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
        const session = await walletSessions.requireSession(sessionContext);
        authorizeAccount(session, "account.read");
        if (!session.tenantId) throw new ProviderError("ACCOUNT_NOT_FOUND", 403);
        let data;
        if (req.method === "POST") {
          if (requestOrigin !== hostOrigin) throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
          if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw new ProviderError("JSON_CONTENT_TYPE_REQUIRED", 415);
          const command = parseLayoutCommand(await readJsonBody(req, MAX_LAYOUT_BYTES));
          // Tenant/session writes must land before the preference FK is used.
          await flushStorage();
          if (await walletSessions.requireSession(sessionContext) !== session) throw new ProviderError("SIGN_IN_REQUIRED", 401);
          const ticket = dashboardLayoutStore.stage(session.tenantId, command);
          await flushStorage();
          if (ticket.error) throw ticket.error;
          if (!ticket.result) throw new ProviderError("DASHBOARD_SAVE_FAILED", 503);
          data = ticket.result;
        } else data = await dashboardLayoutStore.load(session.tenantId);
        if (await walletSessions.requireSession(sessionContext) !== session) throw new ProviderError("SIGN_IN_REQUIRED", 401);
        json(res, 200, { version: 1, route: DASHBOARD_LAYOUTS_ROUTE, state: "ok", data }, requestId, allowedOrigin);
      } catch (error) {
        json(res, error.status ?? 503, errorBody(error.code ?? "DASHBOARD_STORAGE_UNAVAILABLE"), requestId, allowedOrigin);
      }
      return;
    }

    const rewardCaseMatch = url.pathname.match(/^\/api\/reward-review\/cases\/([A-Za-z0-9_-]{8,128})$/);
    const rewardDraftMatch = url.pathname.match(/^\/api\/reward-review\/drafts\/([A-Za-z0-9_-]{8,128})(\/mark-sent)?$/);
    const automationRoute = [AUTOMATION_STATUS_ROUTE, AUTOMATION_PREFERENCES_ROUTE, AUTOMATION_RUN_ROUTE, AUTOMATION_RETRY_ROUTE, REWARD_REVIEW_ROUTE, REWARD_REVIEW_SUMMARY_ROUTE, REWARD_REVIEW_DRAFTS_ROUTE, REWARD_REVIEW_EXPORT_ROUTE].includes(url.pathname)
      || Boolean(rewardCaseMatch || rewardDraftMatch);
    if (automationRoute) {
      try {
        if (runtimeConfig.mode !== "live" || fixtureRequest) throw new ProviderError("LIVE_MODE_REQUIRED", 503);
        if (!hostOrigin || (requestOrigin && requestOrigin !== hostOrigin) || req.headers["sec-fetch-site"] === "cross-site" || (req.method !== "GET" && requestOrigin !== hostOrigin)) throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
        const session = await walletSessions.requireSession(sessionContext);
        authorizeAccount(session, "account.read");
        const tenantId = session.tenantId ?? session.subjectId;
        const readBody = async () => {
          if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw new ProviderError("JSON_CONTENT_TYPE_REQUIRED", 415);
          const body = await readJsonBody(req, 16 * 1024);
          if (!body || typeof body !== "object" || Array.isArray(body)) throw new ProviderError("AUTOMATION_REQUEST_INVALID", 400);
          return body;
        };
        if (url.pathname === AUTOMATION_STATUS_ROUTE) {
          if (req.method !== "GET" || url.search) throw new ProviderError("METHOD_NOT_ALLOWED", 405);
          json(res, 200, { version: 1, route: url.pathname, state: "ok", data: await rewardAutomation.runStatus({ tenantId }) }, requestId, allowedOrigin);
        } else if (url.pathname === AUTOMATION_PREFERENCES_ROUTE) {
          if (req.method === "GET" && !url.search) {
            const [preferences, status] = await Promise.all([rewardAutomation.getPreferences(tenantId), rewardAutomation.runStatus({ tenantId })]);
            json(res, 200, { version: 1, route: url.pathname, state: "ok", data: { preferences, status } }, requestId, allowedOrigin);
          } else if (req.method === "POST" && !url.search) {
            const value = await rewardAutomation.updatePreferences({ tenantId, value: await readBody() });
            json(res, 200, { version: 1, route: url.pathname, state: "ok", data: value }, requestId, allowedOrigin);
          } else throw new ProviderError("METHOD_NOT_ALLOWED", 405);
        } else if (url.pathname === AUTOMATION_RUN_ROUTE || url.pathname === AUTOMATION_RETRY_ROUTE) {
          if (req.method !== "POST" || url.search) throw new ProviderError("METHOD_NOT_ALLOWED", 405);
          const body = await readBody();
          const data = url.pathname === AUTOMATION_RUN_ROUTE
            ? await rewardAutomation.manualRun({ tenantId, kind: body.kind, subjectId: session.subjectId })
            : await rewardAutomation.retryRun({ tenantId, runId: body.runId, subjectId: session.subjectId });
          json(res, 200, { version: 1, route: url.pathname, state: "ok", data }, requestId, allowedOrigin);
        } else if (url.pathname === REWARD_REVIEW_SUMMARY_ROUTE) {
          if (req.method !== "GET" || url.search) throw new ProviderError("METHOD_NOT_ALLOWED", 405);
          json(res, 200, { version: 1, route: url.pathname, state: "ok", data: await rewardAutomation.reviewSummary({ tenantId }) }, requestId, allowedOrigin);
        } else if (url.pathname === REWARD_REVIEW_ROUTE) {
          if (req.method !== "GET" || [...url.searchParams.keys()].some(key => key !== "reportingDate")) throw new ProviderError("READ_QUERY_NOT_ALLOWED", 400);
          const reportingDate = url.searchParams.get("reportingDate") ?? undefined;
          if (reportingDate && !/^\d{4}-\d{2}-\d{2}$/.test(reportingDate)) throw new ProviderError("REWARD_REVIEW_DATE_INVALID", 400);
          const [status, cases, drafts] = await Promise.all([
            rewardAutomation.runStatus({ tenantId }),
            rewardAutomation.listCases({ tenantId }),
            rewardAutomation.listDrafts({ tenantId, reportingDate }),
          ]);
          json(res, 200, { version: 1, route: url.pathname, state: "ok", data: { status, cases, drafts } }, requestId, allowedOrigin);
        } else if (rewardCaseMatch) {
          const caseId = rewardCaseMatch[1];
          if (req.method === "GET" && !url.search) {
            json(res, 200, { version: 1, route: url.pathname, state: "ok", data: await rewardAutomation.getCase({ tenantId, caseId }) }, requestId, allowedOrigin);
          } else if (req.method === "POST" && !url.search) {
            const body = parseRewardCaseUpdate(await readBody());
            const existing = await rewardAutomation.getCase({ tenantId, caseId });
            const patch = { ...body };
            if (body.supportResponse !== undefined) {
              patch.supportStatus = body.supportResponse ? "responded" : existing.firstMarkedSentAt ? "waiting" : "unreported";
              patch.supportResponseAt = body.supportResponse ? new Date().toISOString() : null;
            }
            json(res, 200, { version: 1, route: url.pathname, state: "ok", data: await rewardAutomation.updateCase({ tenantId, caseId, patch }) }, requestId, allowedOrigin);
          } else throw new ProviderError("METHOD_NOT_ALLOWED", 405);
        } else if (url.pathname === REWARD_REVIEW_DRAFTS_ROUTE) {
          if (req.method === "GET" && [...url.searchParams.keys()].every(key => key === "reportingDate")) {
            const reportingDate = url.searchParams.get("reportingDate") ?? undefined;
            if (reportingDate && !/^\d{4}-\d{2}-\d{2}$/.test(reportingDate)) throw new ProviderError("REWARD_REVIEW_DATE_INVALID", 400);
            json(res, 200, { version: 1, route: url.pathname, state: "ok", data: await rewardAutomation.listDrafts({ tenantId, reportingDate }) }, requestId, allowedOrigin);
          } else if (req.method === "POST" && !url.search) {
            const body = parseRewardDraftRequest(await readBody());
            json(res, 200, { version: 1, route: url.pathname, state: "ok", data: await rewardAutomation.generateDraft({ tenantId, ...body }) }, requestId, allowedOrigin);
          } else throw new ProviderError("METHOD_NOT_ALLOWED", 405);
        } else if (url.pathname === REWARD_REVIEW_EXPORT_ROUTE) {
          if (req.method !== "GET" || url.searchParams.getAll("draftId").length !== 1 || [...url.searchParams.keys()].some(key => key !== "draftId")) throw new ProviderError("READ_QUERY_NOT_ALLOWED", 400);
          const draft = await rewardAutomation.getDraft({ tenantId, draftId: url.searchParams.get("draftId") });
          const csv = await rewardAutomation.exportDraft({ tenantId, draftId: draft.draftId });
          res.statusCode = 200;
          res.setHeader("content-type", "text/csv; charset=utf-8");
          res.setHeader("content-disposition", `attachment; filename=reward-review-${draft.reportingDate}.csv`);
          res.setHeader("cache-control", "no-store");
          res.end(csv);
        } else if (rewardDraftMatch) {
          const draftId = rewardDraftMatch[1];
          if (rewardDraftMatch[2] === "/mark-sent") {
            if (req.method !== "POST" || url.search) throw new ProviderError("METHOD_NOT_ALLOWED", 405);
            await readBody();
            json(res, 200, { version: 1, route: url.pathname, state: "ok", data: await rewardAutomation.markDraftSent({ tenantId, draftId, subjectId: session.subjectId }) }, requestId, allowedOrigin);
          } else if (req.method === "GET" && !url.search) {
            json(res, 200, { version: 1, route: url.pathname, state: "ok", data: await rewardAutomation.getDraft({ tenantId, draftId }) }, requestId, allowedOrigin);
          } else if (req.method === "POST" && !url.search) {
            json(res, 200, { version: 1, route: url.pathname, state: "ok", data: await rewardAutomation.updateDraft({ tenantId, draftId, patch: parseRewardDraftUpdate(await readBody()) }) }, requestId, allowedOrigin);
          } else throw new ProviderError("METHOD_NOT_ALLOWED", 405);
        } else throw new ProviderError("APP_ROUTE_NOT_FOUND", 404);
      } catch (error) {
        json(res, error.status ?? 502, errorBody(error.code ?? "AUTOMATION_REQUEST_FAILED"), requestId, allowedOrigin);
      }
      return;
    }

    if (MESSAGE_SCAN_ROUTES.has(url.pathname)) {
      try {
        const isStatus = url.pathname === MESSAGE_SCAN_STATUS_ROUTE;
        const isRetry = url.pathname === MESSAGE_SCAN_RETRY_ROUTE;
        if (fixtureRequest) {
          if (!demoSessionForRequest) throw new ProviderError("DEMO_SESSION_REQUIRED", 503);
          const tenantId = fixtureSession.tenantId ?? fixtureSession.subjectId;
          if (isStatus) {
            if (req.method !== "GET") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
            const selection = parseMessageScanStatusQuery(url.searchParams);
            const result = messageScan.status({ tenantId, runId: selection.runId });
            json(res, 200, { version: 1, ok: true, route: MESSAGE_SCAN_STATUS_ROUTE, state: "ok", data: result }, requestId, allowedOrigin);
          } else {
            if (req.method !== "POST") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
            if (req.headers["sec-fetch-site"] === "cross-site") throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
            let body = {};
            if (/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) body = await readJsonBody(req, 8 * 1024);
            if (body && typeof body !== "object" || Array.isArray(body)) throw new ProviderError("MESSAGE_SCAN_REQUEST_INVALID", 400);
            const started = isRetry
              ? messageScan.startRetry({ tenantId, startedBy: fixtureSession.subjectId, runId: body.runId, context: sessionContext })
              : messageScan.start({ tenantId, startedBy: fixtureSession.subjectId, context: sessionContext });
            const { result: execution, ...run } = started;
            scheduleMessageScanExecution(req, execution);
            json(res, 200, { version: 1, ok: true, route: isRetry ? MESSAGE_SCAN_RETRY_ROUTE : MESSAGE_SCAN_ROUTE, state: "ok", data: { run, items: [] } }, requestId, allowedOrigin);
          }
        } else {
          if (runtimeConfig.mode !== "live") throw new ProviderError("LIVE_MODE_REQUIRED", 503);
          if (!hostOrigin || (requestOrigin && requestOrigin !== hostOrigin) || req.headers["sec-fetch-site"] === "cross-site") throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
          const session = await walletSessions.requireSession(sessionContext);
          authorizeAccount(session, "account.read");
          const tenantId = session.tenantId ?? session.subjectId;
          if (isStatus) {
            if (req.method !== "GET") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
            const selection = parseMessageScanStatusQuery(url.searchParams);
            await messageScanStore.refreshRun?.({ tenantId, runId: selection.runId });
            const result = messageScan.status({ tenantId, runId: selection.runId });
            json(res, 200, { version: 1, ok: true, route: MESSAGE_SCAN_STATUS_ROUTE, state: "ok", data: result }, requestId, allowedOrigin);
          } else {
            if (req.method !== "POST") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
            if (requestOrigin !== hostOrigin) throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
            if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw new ProviderError("JSON_CONTENT_TYPE_REQUIRED", 415);
            if ([...url.searchParams.keys()].length) throw new ProviderError("MESSAGE_SCAN_QUERY_INVALID", 400);
            const body = await readJsonBody(req, 8 * 1024);
            if (!body || typeof body !== "object" || Array.isArray(body)) throw new ProviderError("MESSAGE_SCAN_REQUEST_INVALID", 400);
            await messageScanStore.refreshActiveTenant?.({ tenantId });
            if (isRetry && typeof body.runId === "string") await messageScanStore.refreshRun?.({ tenantId, runId: body.runId });
            const started = isRetry
              ? messageScan.startRetry({ tenantId, startedBy: session.subjectId, runId: body.runId, context: sessionContext })
              : messageScan.start({ tenantId, startedBy: session.subjectId, context: sessionContext });
            const { result: execution, ...run } = started;
            scheduleMessageScanExecution(req, execution);
            json(res, 200, { version: 1, ok: true, route: isRetry ? MESSAGE_SCAN_RETRY_ROUTE : MESSAGE_SCAN_ROUTE, state: "ok", data: { run, items: [] } }, requestId, allowedOrigin);
          }
        }
      } catch (error) {
        json(res, error.status ?? 502, errorBody(error.code ?? "MESSAGE_SCAN_REQUEST_FAILED"), requestId, allowedOrigin);
      }
      return;
    }

    const supportRunMatch = url.pathname === SUPPORT_RUNS_ROUTE ? [null, null] : url.pathname.match(/^\/api\/licenses\/messaging\/support-brain\/runs\/([A-Za-z0-9_-]{1,160})(?:\/(feedback|copied))?$/);
    if (supportRunMatch) {
      try {
        if (url.search) throw new ProviderError("SUPPORT_RUN_QUERY_INVALID", 400);
        if (!hostOrigin || (requestOrigin && requestOrigin !== hostOrigin) || req.headers["sec-fetch-site"] === "cross-site") throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
        if (fixtureRequest && !demoSessionForRequest) throw new ProviderError("DEMO_SESSION_REQUIRED", 503);
        // Fixture runs land in the same support-run store as live ones, so an
        // anonymous demo visitor gets none unless the operator opts in.
        if (fixtureRequest && env.SUPPORT_ASSIST_FIXTURE_RUNS !== "1") throw new ProviderError("SUPPORT_ASSIST_DISABLED", 503);
        if (!fixtureRequest && runtimeConfig.mode !== "live") throw new ProviderError("LIVE_MODE_REQUIRED", 503);
        const session = fixtureRequest
          ? { ...fixtureSession, supportFixture: demoFixture }
          : await walletSessions.requireSession(sessionContext);
        if (!fixtureRequest) {
          authorizeAccount(session, "account.read");
          if (!await supportAssistEnabled(session)) throw new ProviderError("SUPPORT_ASSIST_DISABLED", 503);
        }
        const service = fixtureRequest ? fixtureSupportRuns : supportRuns;
        let data;
        if (supportRunMatch[1] === null) {
          if (req.method !== "POST") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
          if (requestOrigin !== hostOrigin && !fixtureRequest) throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
          if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw new ProviderError("JSON_CONTENT_TYPE_REQUIRED", 415);
          const body = await readJsonBody(req, 8 * 1024);
          parseSupportRunCreate(body);
          if (typeof body?.conversationId === "string" && /^threadref-[0-9a-f]{40}$/.test(body.conversationId)) {
            const target = await runDependencies.loadTarget(session, { licenseId: body.licenseId });
            const participant = target.conversation?.uloUserId ?? target.eligibility?.uloUserId;
            const resolved = target.conversationId && participant
              ? supportConversationScope([session.tenantId ?? session.subjectId, session.subjectId, participant, target.licenseId, target.leaseId, target.conversationId])
              : null;
            if (resolved !== body.conversationId) throw new ProviderError("SUPPORT_RUN_BINDING_INVALID", 409);
            body.conversationId = target.conversationId;
          }
            if (!fixtureRequest && communityAccess.allows(session)) {
              const target = await liveData.readOwnedMessagingTarget(session, { licenseId: body.licenseId });
              await broadcastCommunity.recordContact(session, target, { supportHold: true });
              walletSessions.assertCurrentSession(sessionContext, session);
            }
            data = await service.create({ ...body, session }, { assertSession: fixtureRequest ? () => {} : () => walletSessions.assertCurrentSession(sessionContext, session) });
        } else if (supportRunMatch[2] === null || supportRunMatch[2] === undefined) {
          if (req.method !== "GET") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
          data = await service.get({ session, runId: supportRunMatch[1] });
        } else {
          if (req.method !== "POST") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
          if (requestOrigin !== hostOrigin && !fixtureRequest) throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
          if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw new ProviderError("JSON_CONTENT_TYPE_REQUIRED", 415);
          const body = await readJsonBody(req, 8 * 1024);
          if (!body || typeof body !== "object" || Array.isArray(body) || (supportRunMatch[2] === "feedback" && Object.keys(body).some(key => !["decision", "finalReply"].includes(key)))) throw new ProviderError("SUPPORT_RUN_REQUEST_INVALID", 400);
          data = supportRunMatch[2] === "feedback"
            ? await service.feedback({ ...body, session, runId: supportRunMatch[1] })
            : await service.copied({ session, runId: supportRunMatch[1] });
        }
          const result = { version: 1, ok: true, route: url.pathname, state: "ok", data, sources: [] };
          if (fixtureRequest) json(res, 200, result, requestId, allowedOrigin);
          else return async () => {
            try {
              walletSessions.assertCurrentSession(sessionContext, session);
              if (!await supportAssistEnabled(session)) throw new ProviderError("SUPPORT_ASSIST_DISABLED", 503);
              if (data.settingsRevision && (settingsBacked(session) || isGatewayRevision(data.settingsRevision))) await draftSettings.runtime(session, data.settingsRevision);
              walletSessions.assertCurrentSession(sessionContext, session);
              json(res, 200, result, requestId, allowedOrigin);
            } catch (error) {
              json(res, error.status ?? 502, errorBody(error.code ?? "SUPPORT_RUN_REQUEST_FAILED"), requestId, allowedOrigin);
            }
          };
      } catch (error) {
        json(res, error.status ?? 502, errorBody(error.code ?? "SUPPORT_RUN_REQUEST_FAILED"), requestId, allowedOrigin);
      }
      return;
    }

    // Support Brain is a server-side context boundary. It is deliberately
    // separate from the legacy deterministic assist routes: those routes keep
    // their exact contracts, while this path persists bounded context and
    // provenance and accepts feedback after the existing send review flow.
    if (SUPPORT_BRAIN_ROUTES.has(url.pathname)) {
      try {
        const isFeedback = url.pathname === SUPPORT_BRAIN_FEEDBACK_ROUTE;
        const isContext = url.pathname === SUPPORT_BRAIN_CONTEXT_ROUTE;
        if (fixtureRequest) {
          if (!demoSessionForRequest) throw new ProviderError("DEMO_SESSION_REQUIRED", 503);
          if (isFeedback) {
            if (req.method !== "POST") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
            if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw new ProviderError("JSON_CONTENT_TYPE_REQUIRED", 415);
            if ([...url.searchParams.keys()].length) throw new ProviderError("SUPPORT_BRAIN_QUERY_INVALID", 400);
            const body = await readJsonBody(req, 16 * 1024);
            const result = await supportBrain.feedback({ ...body, tenantId: fixtureSession.tenantId ?? fixtureSession.subjectId });
            json(res, 200, { version: 1, ok: true, route: SUPPORT_BRAIN_FEEDBACK_ROUTE, data: result }, requestId, allowedOrigin);
          } else if (isContext) {
            if (req.method !== "GET") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
            if ([...url.searchParams.keys()].some(key => key !== "threadId") || url.searchParams.getAll("threadId").length !== 1) throw new ProviderError("SUPPORT_BRAIN_QUERY_INVALID", 400);
            const result = await supportBrain.context({ tenantId: fixtureSession.tenantId ?? fixtureSession.subjectId, threadId: url.searchParams.get("threadId") });
            json(res, 200, { version: 1, route: SUPPORT_BRAIN_CONTEXT_ROUTE, state: result ? "ok" : "unavailable", data: result, sources: [{ id: "support.context", state: result ? "ok" : "unavailable" }] }, requestId, allowedOrigin);
          } else {
            if (req.method !== "GET") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
            const selection = parseSupportBrainDraftQuery(url.searchParams);
            const target = fixtureMessagingTarget(new URLSearchParams({ licenseId: selection.licenseId, page: String(selection.page) }));
            const conversation = normalizeMessagingConversation(authenticatedFixture.messagingDetail.conversation, { licenseId: target.licenseId, leaseId: target.leaseId, subjectId: fixtureSession.subjectId });
            const result = await prepareInAppSupportReplyDraft(supportBrain, fixtureSession, target, conversation, {
              threadId: selection.threadId,
              loadLicenseMetrics: liveData.readOwnedLicenseUloMetrics,
            });
            json(res, 200, { version: 1, route: SUPPORT_BRAIN_DRAFT_ROUTE, state: "ok", data: result, sources: [{ id: "support.policy", state: "ok" }, { id: "support.context", state: "ok" }, { id: "support.live-evidence", state: "ok" }] }, requestId, allowedOrigin);
          }
        } else {
          if (runtimeConfig.mode !== "live") throw new ProviderError("LIVE_MODE_REQUIRED", 503);
          if (!hostOrigin || (requestOrigin && requestOrigin !== hostOrigin) || req.headers["sec-fetch-site"] === "cross-site") throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
          const session = await walletSessions.requireSession(sessionContext);
          authorizeAccount(session, "account.read");
          if (isFeedback) {
            if (req.method !== "POST") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
            if (requestOrigin !== hostOrigin) throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
            if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw new ProviderError("JSON_CONTENT_TYPE_REQUIRED", 415);
            if ([...url.searchParams.keys()].length) throw new ProviderError("SUPPORT_BRAIN_QUERY_INVALID", 400);
            const body = await readJsonBody(req, 16 * 1024);
            const result = await supportBrain.feedback({ ...body, tenantId: session.tenantId ?? session.subjectId });
            json(res, 200, { version: 1, ok: true, route: SUPPORT_BRAIN_FEEDBACK_ROUTE, data: result }, requestId, allowedOrigin);
          } else if (isContext) {
            if (req.method !== "GET") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
            if ([...url.searchParams.keys()].some(key => key !== "threadId") || url.searchParams.getAll("threadId").length !== 1) throw new ProviderError("SUPPORT_BRAIN_QUERY_INVALID", 400);
            const result = await supportBrain.context({ tenantId: session.tenantId ?? session.subjectId, threadId: url.searchParams.get("threadId") });
            json(res, 200, { version: 1, route: SUPPORT_BRAIN_CONTEXT_ROUTE, state: result ? "ok" : "unavailable", data: result, sources: [{ id: "support.context", state: result ? "ok" : "unavailable" }] }, requestId, allowedOrigin);
          } else {
            if (req.method !== "GET") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
            const selection = parseSupportBrainDraftQuery(url.searchParams);
            const target = await liveData.readOwnedMessagingTarget(session, { licenseId: selection.licenseId, page: selection.page });
            const conversation = target.conversationId ? await liveData.readMessagingConversation(session, { ...target, subjectId: session.subjectId }) : null;
            const result = await prepareInAppSupportReplyDraft(supportBrain, session, target, conversation, {
              threadId: selection.threadId,
              loadLicenseMetrics: liveData.readOwnedLicenseUloMetrics,
            });
            json(res, 200, { version: 1, route: SUPPORT_BRAIN_DRAFT_ROUTE, state: "ok", data: result, sources: [{ id: "support.policy", state: "ok" }, { id: "support.context", state: "ok" }, { id: "support.live-evidence", state: "ok" }] }, requestId, allowedOrigin);
          }
        }
      } catch (error) {
        json(res, error.status ?? 502, errorBody(error.code ?? "SUPPORT_BRAIN_REQUEST_FAILED"), requestId, allowedOrigin);
      }
      return;
    }

    if (MESSAGE_ASSIST_ROUTES.has(url.pathname)) {
      try {
        if (req.method !== "GET") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
        if (fixtureRequest) {
          if (!demoSessionForRequest) throw new ProviderError("DEMO_SESSION_REQUIRED", 503);
          // Keep the conservative assist queue on the captured single-target
          // contract. The richer demo inventory is still searchable and its
          // conversations are readable, while this bounded draft surface stays
          // aligned with the reviewed fixture path until multi-target assist
          // evidence is captured.
          const messageAssist = fixtureMessageAssist;
          const result = url.pathname === MESSAGE_ASSIST_DRAFT_ROUTE
            ? await messageAssist.one(sessionContext, url.searchParams)
            : await messageAssist.batch(sessionContext, url.searchParams);
          json(res, 200, polishMessageAssistEnvelope(result), requestId, allowedOrigin);
      } else {
          if (runtimeConfig.mode !== "live") throw new ProviderError("LIVE_MODE_REQUIRED", 503);
          if (!hostOrigin || (requestOrigin && requestOrigin !== hostOrigin) || req.headers["sec-fetch-site"] === "cross-site") throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
          const session = await walletSessions.requireSession(sessionContext);
          // Validate the batch window before metering so malformed or
          // out-of-range limits always fail as the adapter contract requires,
          // not as a misleading billing decision.
          const isDraft = url.pathname === MESSAGE_ASSIST_DRAFT_ROUTE;
          const quantity = isDraft ? 1 : parseMessageAssistBatchQuery(url.searchParams).limit;
          // The metered quantity is what the adapter reported, so it is captured
          // where it is decided instead of recomputed from the response.
          let consumed = 0;
          let result;
          try {
            result = await tenantDirectory.runMetered(session, quantity, async () => {
              const value = isDraft
                ? await liveMessageAssist.one(sessionContext, url.searchParams)
                : await liveMessageAssist.batch(sessionContext, url.searchParams);
              consumed = isDraft ? 1 : value.data?.returnedCount ?? 0;
              return { value, consumed };
            });
          } catch (error) {
            // The meter denies through the same authorization decision an
            // explicit `authorize` call makes, so a denial is recorded here too.
            // A concurrency conflict or a storage fault is not a denial.
            if (isAuthorizationDenial(error)) recordDenial(session, "message.assist", error);
            throw error;
          }
          // Meter/storage completion can await I/O after the draft's own check.
          // Bind the response to the same still-authenticated browser session.
          if (await walletSessions.requireSession(sessionContext) !== session) throw new ProviderError("SIGN_IN_REQUIRED", 401);
          // Recorded for every handled request, including one that returned no
          // licenses and therefore moved the meter by zero.
          auditLog.record({
            eventType: "message_assist_used",
            accountId: session.tenantId,
            metadata: { route: isDraft ? "draft" : "batch", quantity: consumed },
          });
          // The durable boundary can outlive this session. Defer publication
          // on both hosts until every queued write has completed; the final
          // guard is synchronous and cannot queue another unflushed mutation.
          return () => {
            try {
              walletSessions.assertCurrentSession(sessionContext, session);
              json(res, 200, polishMessageAssistEnvelope(result), requestId, allowedOrigin);
            } catch (error) {
              json(res, error.status ?? 502, errorBody(error.code ?? "MESSAGE_ASSIST_REQUEST_FAILED"), requestId, allowedOrigin);
            }
          };
        }
      } catch (error) {
        json(res, error.status ?? 502, errorBody(error.code ?? "MESSAGE_ASSIST_REQUEST_FAILED"), requestId, allowedOrigin);
      }
      return;
    }

    if (MESSAGING_ROUTES.has(url.pathname)) {
      if (fixtureRequest) {
        try {
          if (!demoSessionForRequest) throw new ProviderError("DEMO_SESSION_REQUIRED", 503);
          if (url.pathname === MESSAGING_READ_ROUTE) {
            if (req.method !== "GET") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
            json(res, 200, fixtureMessagingData(url.searchParams, demoSessionForRequest ? demoFixture : authenticatedFixture, env.SUPPORT_ASSIST_FIXTURE_RUNS === "1"), requestId, allowedOrigin);
          } else {
            if (url.pathname === MESSAGING_CONFIRM_ROUTE) throw new ProviderError("LIVE_MESSAGING_NOT_ACCEPTED", 503);
            if (req.method !== "POST") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
            if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw new ProviderError("JSON_CONTENT_TYPE_REQUIRED", 415);
            if ([...url.searchParams.keys()].length) throw new ProviderError("MESSAGING_REQUEST_INVALID", 400);
            const body = await readJsonBody(req, 16 * 1024);
            json(res, 200, { version: 1, ok: true, ...fixtureMessagingPreview(body, demoSessionForRequest ? demoFixture : authenticatedFixture) }, requestId, allowedOrigin);
          }
        } catch (error) {
          json(res, error.status ?? 502, errorBody(error.code ?? "MESSAGING_REQUEST_FAILED"), requestId, allowedOrigin);
        }
        return;
      }
      try {
        if (runtimeConfig.mode !== "live") throw new ProviderError("LIVE_MODE_REQUIRED", 503);
        if (!hostOrigin || (requestOrigin && requestOrigin !== hostOrigin) || req.headers["sec-fetch-site"] === "cross-site") throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
        if (url.pathname === MESSAGING_READ_ROUTE) {
          if (req.method !== "GET") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
          const result = await licenseMessaging.read(sessionContext, url.searchParams);
          const session = await walletSessions.requireSession(sessionContext);
          const receipt = result.deliveryReceipt;
          delete result.deliveryReceipt;
          if (receipt) {
            if (receipt.supportRunId) await supportRuns.verifiedSent({ session, runId: receipt.supportRunId, body: receipt.supportRunBody, sentAt: receipt.sentAt });
            result.data.deliveryReceipt = { messageId: receipt.messageId, sentAt: receipt.sentAt, body: receipt.body };
          }
          result.data.replyAssist = { mode: await supportAssistEnabled(session) ? "model" : "legacy", ...(draftSettings.usesGateway(session) ? { provider: "ai-gateway", model: draftGatewayConfig.model } : { provider: "openai-responses", model: "gpt-6-luna" }) };
          walletSessions.assertCurrentSession(sessionContext, session);
          json(res, 200, result, requestId, allowedOrigin);
        } else {
          if (req.method !== "POST") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
          if (requestOrigin !== hostOrigin) throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
          if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw new ProviderError("JSON_CONTENT_TYPE_REQUIRED", 415);
          if ([...url.searchParams.keys()].length) throw new ProviderError("MESSAGING_REQUEST_INVALID", 400);
          const body = await readJsonBody(req, 16 * 1024);
          let result;
          if (url.pathname === MESSAGING_PREVIEW_ROUTE) {
            const { supportRunId, ...messageBody } = body;
            if (supportRunId !== undefined) {
              const session = await walletSessions.requireSession(sessionContext);
              await authorizeSupportDelivery({ session, runId: supportRunId, licenseId: messageBody.licenseId, body: normalizeMessageBody(messageBody.body) });
            }
            result = await licenseMessaging.preview(sessionContext, messageBody, { supportRunId: supportRunId ?? null });
          } else {
            result = await licenseMessaging.confirm(sessionContext, body);
            if (result.state === "verified" && result.supportRunId) {
              const session = await walletSessions.requireSession(sessionContext);
              await supportRuns.verifiedSent({ session, runId: result.supportRunId, body: result.supportRunBody, sentAt: result.sentAt });
            }
          }
          const { supportRunId: _supportRunId, supportRunBody: _supportRunBody, ...publicResult } = result;
          json(res, 200, { version: 1, ok: true, ...publicResult }, requestId, allowedOrigin);
        }
      } catch (error) {
        json(res, error.status ?? 502, errorBody(error.code ?? "MESSAGING_REQUEST_FAILED"), requestId, allowedOrigin);
      }
      return;
    }

    if (MESSAGING_BROADCAST_ROUTES.has(url.pathname)) {
      // Same origin, method, and content-type gates as the single-license
      // messaging routes, because these are account-scoped messaging reads and
      // commands rather than general application reads.
      if (fixtureRequest) {
        try {
          if (!demoSessionForRequest) throw new ProviderError("DEMO_SESSION_REQUIRED", 503);
          // Broadcast remains the bounded single-target fixture contract. The
          // richer demo inventory is intentionally read-only and is exposed by
          // the dashboard, inventory, insights, and direct-message reads.
          const messagingBroadcast = fixtureMessagingBroadcast;
          if (url.pathname === MESSAGING_BROADCAST_AUDIENCE_ROUTE) {
            if (req.method !== "GET") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
            const result = await messagingBroadcast.audience({}, url.searchParams);
            json(res, 200, { ...result, data: { ...result.data, source: "synthetic-fixture" } }, requestId, allowedOrigin);
          } else {
            if (req.method !== "POST") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
            if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw new ProviderError("JSON_CONTENT_TYPE_REQUIRED", 415);
            if ([...url.searchParams.keys()].length) throw new ProviderError("MESSAGING_BROADCAST_REQUEST_INVALID", 400);
            const body = await readJsonBody(req, 16 * 1024);
            const result = url.pathname === MESSAGING_BROADCAST_PREVIEW_ROUTE
              ? await messagingBroadcast.preview({}, body)
              : await messagingBroadcast.confirm({}, body);
            json(res, 200, result, requestId, allowedOrigin);
          }
        } catch (error) {
          json(res, error.status ?? 502, errorBody(error.code ?? "MESSAGING_BROADCAST_REQUEST_FAILED"), requestId, allowedOrigin);
        }
        return;
      }
      try {
        if (runtimeConfig.mode !== "live") throw new ProviderError("LIVE_MODE_REQUIRED", 503);
        if (!hostOrigin || (requestOrigin && requestOrigin !== hostOrigin) || req.headers["sec-fetch-site"] === "cross-site") throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
        if (url.pathname === MESSAGING_BROADCAST_AUDIENCE_ROUTE) {
          if (req.method !== "GET") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
          json(res, 200, await messagingBroadcast.audience(sessionContext, url.searchParams), requestId, allowedOrigin);
        } else {
          if (req.method !== "POST") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
          if (requestOrigin !== hostOrigin) throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
          if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw new ProviderError("JSON_CONTENT_TYPE_REQUIRED", 415);
          if ([...url.searchParams.keys()].length) throw new ProviderError("MESSAGING_BROADCAST_REQUEST_INVALID", 400);
          const body = await readJsonBody(req, 16 * 1024);
          const result = url.pathname === MESSAGING_BROADCAST_PREVIEW_ROUTE
            ? await messagingBroadcast.preview(sessionContext, body)
            : await messagingBroadcast.confirm(sessionContext, body);
          json(res, 200, result, requestId, allowedOrigin);
        }
      } catch (error) {
        json(res, error.status ?? 502, errorBody(error.code ?? "MESSAGING_BROADCAST_REQUEST_FAILED"), requestId, allowedOrigin);
      }
      return;
    }

    // The embed script. It is public, dependency-free, and served by this
    // handler rather than the asset site on purpose: both runtimes already send
    // every `/api/*` request here, so the snippet has one URL that works
    // wherever NodeHub runs, and the built asset directory stays one Vite
    // output. The response is a constant string, so it is generated once.
    if (isLicensePassWidgetScriptPath(url.pathname)) {
      if (req.method !== "GET" && req.method !== "HEAD") {
        json(res, 405, errorBody("METHOD_NOT_ALLOWED"), requestId, allowedOrigin);
        return;
      }
      for (const [name, value] of Object.entries(licensePassWidgetAssetHeaders())) res.setHeader(name, value);
      res.setHeader("x-request-id", requestId);
      res.end(req.method === "HEAD" ? undefined : licensePassEmbedScript);
      return;
    }

    // The framed dispenser. Framing is allowed on this document alone. The
    // token never appears in the URL, and the operator console stays unframed.
    if (url.pathname === LICENSE_PASS_EMBED_PATH) {
      if (req.method !== "GET" && req.method !== "HEAD") {
        json(res, 405, errorBody("METHOD_NOT_ALLOWED"), requestId, allowedOrigin);
        return;
      }
      const embedDocument = licensePassEmbedDocument();
      res.statusCode = 200;
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.setHeader("cache-control", "public, max-age=300");
      res.setHeader("x-content-type-options", "nosniff");
      res.setHeader("referrer-policy", "no-referrer");
      res.setHeader("content-security-policy", await licensePassEmbedContentSecurityPolicy(embedDocument.script));
      res.setHeader("x-request-id", requestId);
      res.end(req.method === "HEAD" ? undefined : embedDocument.html);
      return;
    }

    if (url.pathname.startsWith(LICENSE_PASS_HOSTED_REQUEST_PATH_PREFIX)) {
      if (req.method !== "GET" && req.method !== "HEAD") {
        json(res, 405, errorBody("METHOD_NOT_ALLOWED"), requestId, allowedOrigin);
        return;
      }
      const tokenSegment = url.pathname.slice(LICENSE_PASS_HOSTED_REQUEST_PATH_PREFIX.length);
      if (!tokenSegment || tokenSegment.includes("/") || !/^[A-Za-z0-9_-]{16,128}$/.test(tokenSegment)) {
        json(res, 404, errorBody("LICENSE_PASS_WIDGET_NOT_FOUND"), requestId, allowedOrigin);
        return;
      }
      const hostedDocument = licensePassHostedRequestDocument();
      res.statusCode = 200;
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.setHeader("cache-control", "no-store");
      res.setHeader("x-content-type-options", "nosniff");
      res.setHeader("referrer-policy", "no-referrer");
      res.setHeader("content-security-policy", await licensePassHostedRequestContentSecurityPolicy(hostedDocument.script));
      res.setHeader("x-request-id", requestId);
      res.end(req.method === "HEAD" ? undefined : hostedDocument.html);
      return;
    }

    // The anonymous half of the widget. Pass-scoped token and exact partner
    // Origin policy govern admission; Origin is not visitor authentication.
    // This separate replay route above is read-only and never falls through to
    // admission. Both new-admission routes below obey the issuance gate and rate
    // limiter; the cap-one request route may read a confirmed same-key result
    // while frozen. Nothing here is cached and no answer carries a provider id.
    if (url.pathname === LICENSE_PASS_REPLAY_ROUTE) {
      try {
        if (req.method !== "POST") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
        if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw new ProviderError("JSON_CONTENT_TYPE_REQUIRED", 415);
        if ([...url.searchParams.keys()].length) throw new ProviderError("LICENSE_PASS_REQUEST_INVALID", 400);
        const body = await readJsonBody(req, LICENSE_PASS_MAX_BODY_BYTES);
        const feature = fixtureRequest ? fixtureLicensePass : licensePass;
        const result = await feature.replayAssignedRequest(body, { origin: requestOrigin });
        publicWidgetJson(res, 200, { version: 1, route: url.pathname, state: "ok", ...result }, requestId);
      } catch (error) {
        publicWidgetJson(res, error.status ?? 502, errorBody(error.code ?? "LICENSE_PASS_REQUEST_FAILED"), requestId);
      }
      return;
    }

    if (url.pathname === '/api/license-pass/admin/bulk-create' || url.pathname === '/api/operator/license-pass/bulk-revoke') {
      const isCreate = url.pathname.endsWith('/bulk-create');
      try {
        if (req.method !== 'POST') throw new ProviderError('METHOD_NOT_ALLOWED', 405);
        let ownerSession;
        if (isCreate) {
          if (!licensePassAdminToolsEnabledFromEnv(env) || fixtureRequest) throw new ProviderError('ADMIN_TOOLS_DISABLED', 404);
          if (runtimeConfig.mode !== 'live') throw new ProviderError('LIVE_MODE_REQUIRED', 503);
          if (!hostOrigin || requestOrigin !== hostOrigin || req.headers['sec-fetch-site'] === 'cross-site') throw new ProviderError('AUTH_ORIGIN_REQUIRED', 403);
          ownerSession = await accountSessions.requireSession(sessionContext);
          assertTenantOwner(ownerSession);
        } else {
          const auth = await authenticateOperatorRevoke(req.headers.authorization, env.NODEHUB_OPERATOR_REVOKE_TOKEN_SHA256);
          if (auth !== 'authorized') throw new ProviderError(auth === 'disabled' ? 'OPERATOR_REVOKE_DISABLED' : 'OPERATOR_REVOKE_UNAUTHORIZED', auth === 'disabled' ? 503 : 401);
          if (fixtureRequest) throw new ProviderError('OPERATOR_REVOKE_DISABLED', 503);
        }
        if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '') || [...url.searchParams.keys()].length) throw new ProviderError('LICENSE_PASS_REQUEST_INVALID', 400);
        const body = await readJsonBody(req, LICENSE_PASS_MAX_BODY_BYTES);
        const allowed = new Set(isCreate ? ['ids', 'widgetId', 'idempotencyKey', 'dryRun'] : ['ids', 'targetKind', 'reason', 'idempotencyKey', 'dryRun']);
        if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !allowed.has(key))
          || !Array.isArray(body.ids) || !body.ids.length || typeof body.idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(body.idempotencyKey)
          || (body.dryRun !== undefined && typeof body.dryRun !== 'boolean')
          || (isCreate ? typeof body.widgetId !== 'string' || !body.widgetId : !LICENSE_PASS_REVOKE_REASONS.includes(body.reason) || (body.targetKind !== undefined && !['license', 'lead'].includes(body.targetKind)))) throw new ProviderError('LICENSE_PASS_REQUEST_INVALID', 400);
        const db = d1DatabaseFromEnv(env);
        if (!db) throw new ProviderError('ADMIN_TOOLS_STORAGE_UNAVAILABLE', 503);
        const store = licensePassStoreFromEnv(env), ledger = createD1BulkItemLedger(db);
        const dryRun = body.dryRun !== false;
        const activeEnv = licensePassWritesFrozen && !dryRun ? { ...env, NODEHUB_LICENSE_PASS_BULK_ENABLED: '0' } : env;
        const pacedWriteForTenant = tenantId => createD1OperatorBulkWritePacer({ db, tenantId, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)) });
        const common = { env: activeEnv, ids: body.ids, idempotencyKey: body.idempotencyKey, dryRun, ledger, store, feature: licensePass,
          readLicensePassBulkTarget: liveData.readLicensePassBulkTarget, readLeaseCode: liveData.readLicensePassLease };
        let results;
        if (isCreate) {
          const session = ownerSession;
          const getProviderSession = async tenantId => {
            const current = await accountSessions.requireSession(sessionContext);
            assertTenantOwner(current);
            if (current.tenantId !== tenantId || current.subjectId !== session.subjectId || current.walletAddress !== session.walletAddress) throw new ProviderError('SIGN_IN_REQUIRED', 401);
            return accountSessions.requireTenantSession(tenantId);
          };
          results = await executeAuditedBulkCreates({ ...common, context: sessionContext, widgetId: body.widgetId,
            tenantId: session.tenantId, subjectId: session.subjectId, walletAddress: session.walletAddress,
            getProviderSession, pacedWrite: pacedWriteForTenant(session.tenantId) });
        } else {
          const resolveOwner = async ({ id, targetKind }) => {
            const resolved = await store.resolveOperatorRevoke(targetKind === 'lead' ? { leadId: id } : { licenseId: id });
            if (!resolved?.tenantId) return null;
            if (typeof tenantDirectory.loadTenant === 'function' && !await tenantDirectory.loadTenant(resolved.tenantId)) return null;
            const tenant = tenantDirectory.getTenant(resolved.tenantId);
            return { tenantId: resolved.tenantId, subjectId: tenant.owner.subjectId, walletAddress: tenant.owner.walletAddress };
          };
          results = await executeAuditedBulkRevokes({ ...common, reason: body.reason, targetKind: body.targetKind ?? 'license', resolveOwner,
            getProviderSession: accountSessions.requireTenantSession, pacedWriteForTenant });
        }
        json(res, 200, { results }, requestId, isCreate ? allowedOrigin : undefined);
      } catch (error) {
        const code = typeof error?.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(error.code) ? error.code : 'BULK_REQUEST_UNAVAILABLE';
        json(res, Number.isInteger(error?.status) ? error.status : 503, errorBody(code), requestId);
      }
      return;
    }

    // Bearer-only storage re-key (NODEHUB_OPERATOR_REKEY_TOKEN_SHA256). It
    // touches only encrypted D1 columns, answers names and counts, and is
    // disabled unless its own token hash is configured.
    if (url.pathname === STORAGE_REKEY_ROUTE) {
      const { status, body } = await handleStorageRekeyRequest({
        method: req.method,
        authorization: req.headers.authorization,
        contentType: req.headers["content-type"],
        hasQuery: [...url.searchParams.keys()].length > 0,
        readBody: () => readJsonBody(req, 4096),
        env,
        fixture: fixtureRequest,
      });
      json(res, status, body, requestId);
      return;
    }

    if (url.pathname === LICENSE_PASS_OPERATOR_REVOKE_ROUTE) {
      const reply = (status, body) => json(res, status, { old_code_rejection: "unverified", ...body }, requestId);
      try {
        if (req.method !== "POST") { reply(405, { status: "refused", reasonCode: "METHOD_NOT_ALLOWED" }); return; }
        const auth = await authenticateOperatorRevoke(req.headers.authorization, env.NODEHUB_OPERATOR_REVOKE_TOKEN_SHA256);
        if (auth === "disabled") {
          if (env.NODEHUB_LICENSE_PASS_OPERATOR_REVOKE_ENABLED === "1") {
            try { await licensePass.operatorRevoke(null, { refusalReason: "OPERATOR_REVOKE_DISABLED" }); } catch { /* disabled remains fail-closed */ }
          }
          reply(503, { status: "refused", reasonCode: "OPERATOR_REVOKE_DISABLED" }); return;
        }
        if (auth !== "authorized") {
          try { await licensePass.operatorRevoke(null, { refusalReason: "OPERATOR_REVOKE_UNAUTHORIZED" }); } catch { /* authentication still fails closed */ }
          reply(401, { status: "refused", reasonCode: "OPERATOR_REVOKE_UNAUTHORIZED" }); return;
        }
        if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "") || [...url.searchParams.keys()].length) {
          const result = await licensePass.operatorRevoke(null, { refusalReason: "INVALID_REQUEST" });
          reply(result.status === "refused" ? 400 : 503, result); return;
        }
        let body;
        try { body = await readJsonBody(req, LICENSE_PASS_MAX_BODY_BYTES); }
        catch (error) {
          const result = await licensePass.operatorRevoke(null, { refusalReason: "INVALID_REQUEST" });
          reply(result.status === "refused" ? (error?.status === 413 ? 413 : 400) : 503, result); return;
        }
        if (fixtureRequest) {
          const result = await licensePass.operatorRevoke(body, { refusalReason: "OPERATOR_REVOKE_DISABLED" });
          reply(503, result); return;
        }
        if (licensePassWritesFrozen && body?.dryRun === false) {
          const result = await licensePass.operatorRevoke(body, { refusalReason: "LICENSE_PASS_WRITES_FROZEN" });
          reply(503, result); return;
        }
        const result = await licensePass.operatorRevoke(body);
        reply(result.status === "unknown_retry" ? 202 : 200, result);
      } catch {
        reply(503, { status: "unknown_retry" });
      }
      return;
    }

    // Admin-confirmed revoke. Off by default; while off or frozen it answers
    // before reading the body, so neither state has a side effect. The same
    // JSON, query-string and size gates as the request route apply. The
    // fixture instance never serves it.
    if (url.pathname === LICENSE_PASS_REVOKE_ROUTE) {
      const revokeJson = (status, body) => publicWidgetJson(res, status, body, requestId);
      try {
        if (req.method !== "POST") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
        if (!licensePassRevokeEnabledFromEnv(env) || fixtureRequest) throw new ProviderError("LICENSE_PASS_REVOKE_DISABLED", 503);
        if (licensePassWritesFrozen) throw new ProviderError("LICENSE_PASS_WRITES_FROZEN", 503);
        if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw new ProviderError("JSON_CONTENT_TYPE_REQUIRED", 415);
        if ([...url.searchParams.keys()].length) throw new ProviderError("LICENSE_PASS_REQUEST_INVALID", 400);
        const body = await readJsonBody(req, LICENSE_PASS_MAX_BODY_BYTES);
        const result = await licensePass.revoke(body, { origin: requestOrigin, clientKey: publicLicensePassClientKey(req) });
        revokeJson(200, { status: result.status, revokedAt: result.revokedAt });
      } catch (error) {
        const code = typeof error?.code === "string" && /^[A-Z0-9_]{1,64}$/.test(error.code) ? error.code : "LICENSE_PASS_REQUEST_FAILED";
        revokeJson(Number.isInteger(error?.status) ? error.status : 502, { error: code });
      }
      return;
    }

    if (url.pathname === LICENSE_PASS_CLAIM_ROUTE
      || url.pathname === LICENSE_PASS_REQUEST_ROUTE
      || url.pathname.startsWith(LICENSE_PASS_WIDGET_ROUTE_PREFIX)
      || url.pathname.startsWith(LICENSE_PASS_PASS_ROUTE_PREFIX)) {
      try {
        const feature = fixtureRequest ? fixtureLicensePass : licensePass;
        let result;
        if (url.pathname === LICENSE_PASS_CLAIM_ROUTE || url.pathname === LICENSE_PASS_REQUEST_ROUTE) {
          if (req.method !== "POST") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
          if (licensePassWritesFrozen && (url.pathname !== LICENSE_PASS_REQUEST_ROUTE || env.NODEHUB_LICENSE_PASS_CAP1_PILOT !== "1")) throw new ProviderError("LICENSE_PASS_WRITES_FROZEN", 503);
          if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw new ProviderError("JSON_CONTENT_TYPE_REQUIRED", 415);
          if ([...url.searchParams.keys()].length) throw new ProviderError("LICENSE_PASS_REQUEST_INVALID", 400);
          const body = await readJsonBody(req, LICENSE_PASS_MAX_BODY_BYTES);
          if (licensePassWritesFrozen) {
            result = await feature.recoverAssignedRequest(body, { origin: requestOrigin });
            if (!result) throw new ProviderError("LICENSE_PASS_WRITES_FROZEN", 503);
          } else {
          result = url.pathname === LICENSE_PASS_REQUEST_ROUTE
            ? await feature.request(body, { clientKey: publicLicensePassClientKey(req), origin: requestOrigin, schedule: typeof req.waitUntil === "function" ? req.waitUntil.bind(req) : null })
            : await feature.claim(body, { origin: requestOrigin, requirePolicy: true, clientKey: publicLicensePassClientKey(req) });
          }
        } else if (url.pathname.startsWith(LICENSE_PASS_WIDGET_ROUTE_PREFIX)) {
          if (req.method !== "GET") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
          result = await feature.publicWidget(url.pathname.slice(LICENSE_PASS_WIDGET_ROUTE_PREFIX.length), { origin: requestOrigin });
          if (licensePassWritesFrozen) result = { ...result, data: { ...result.data, available: false, writesFrozen: true } };
        } else {
          if (req.method !== "GET") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
          result = await feature.readPass(url.pathname.slice(LICENSE_PASS_PASS_ROUTE_PREFIX.length), req.headers[LICENSE_PASS_CLAIM_HEADER]);
        }
        publicWidgetJson(res, 200, { version: 1, route: url.pathname, state: "ok", ...result }, requestId);
      } catch (error) {
        publicWidgetJson(res, error.status ?? 502, errorBody(error.code ?? "LICENSE_PASS_REQUEST_FAILED"), requestId);
      }
      return;
    }

    if (url.pathname === EARLY_MATCH_VERIFY_ROUTE) {
      try {
        if (req.method !== "POST") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
        if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw new ProviderError("JSON_CONTENT_TYPE_REQUIRED", 415);
        if ([...url.searchParams.keys()].length) throw new ProviderError("EARLY_MATCH_REQUEST_INVALID", 400);
        const body = await readJsonBody(req, 65536);
        const result = await earlyMatch.verify({ body, authorization: req.headers.authorization });
        json(res, result.status, result.body, requestId);
      } catch (error) {
        const status = Number.isInteger(error?.status) ? error.status : 502;
        const code = typeof error?.code === "string" && /^[A-Z0-9_]{1,64}$/.test(error.code) ? error.code : "EARLY_MATCH_VERIFY_FAILED";
        if (status >= 500) console.error(JSON.stringify({ event: "early_match_verify_failed", code, status }));
        json(res, status, errorBody(code), requestId);
      }
      return;
    }

    if (["/api/license-pass/admin/alias", "/api/license-pass/admin/terms/preview", "/api/license-pass/admin/terms/confirm", "/api/license-pass/admin/extend", "/api/license-pass/admin/bulk-extend"].includes(url.pathname)) {
      try {
        if (!licensePassAdminToolsEnabledFromEnv(env) || fixtureRequest) throw new ProviderError("ADMIN_TOOLS_DISABLED", 404);
        if (runtimeConfig.mode !== "live") throw new ProviderError("LIVE_MODE_REQUIRED", 503);
        if (req.method !== "POST") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
        if (!hostOrigin || requestOrigin !== hostOrigin || req.headers["sec-fetch-site"] === "cross-site") throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
        if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw new ProviderError("JSON_CONTENT_TYPE_REQUIRED", 415);
        if ([...url.searchParams.keys()].length) throw new ProviderError("LICENSE_PASS_REQUEST_INVALID", 400);
        const session = await accountSessions.requireSession(sessionContext);
        assertTenantOwner(session);
        const body = await readJsonBody(req, LICENSE_PASS_MAX_BODY_BYTES);
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new ProviderError("LICENSE_PASS_REQUEST_INVALID", 400);
        const exactKeys = keys => Object.keys(body).length === keys.length && keys.every(key => Object.hasOwn(body, key));
        let result;
        if (url.pathname.endsWith("/extend") || url.pathname.endsWith("/bulk-extend")) {
          result = refusePassExtension(env);
        } else {
          const db = d1DatabaseFromEnv(env);
          if (!db) throw new ProviderError("ADMIN_TOOLS_STORAGE_UNAVAILABLE", 503);
          if (url.pathname.endsWith("/alias")) {
            if (!exactKeys(["licenseId", "alias"])) throw new ProviderError("LICENSE_PASS_REQUEST_INVALID", 400);
            if (licensePassWritesFrozen || env.UNETWORK_LIVE_MUTATIONS !== "1") throw new ProviderError("LICENSE_PASS_WRITES_FROZEN", 503);
            const currentOwner = async () => {
              const current = await accountSessions.requireSession(sessionContext);
              assertTenantOwner(current);
              if (current !== session) throw new ProviderError("SIGN_IN_REQUIRED", 401);
              return current;
            };
            result = await updatePassAlias({ env, licenseId: body.licenseId, alias: body.alias,
              readOwnedRow: async licenseId => { const rows = await liveLicensePassTargets(await currentOwner(), [licenseId], { requireListAlias: true }); await currentOwner(); return rows.find(row => row.id === licenseId) ?? null; },
              pacedWrite: createD1OperatorBulkWritePacer({ db, tenantId: session.tenantId, wait: false, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)) }),
              writeAlias: async aliasBody => providerRequest("/rest/v1/rpc/licenses_update_license_alias", { method: "POST", accessToken: (await currentOwner()).accessToken, body: aliasBody, classifyClientError: true }),
            });
          } else {
            if (licensePassWritesFrozen && url.pathname.endsWith("/confirm")) throw new ProviderError("LICENSE_PASS_WRITES_FROZEN", 503);
            const commands = createAdminTermsCommands({ env, sessions: accountSessions, assertOwner: assertTenantOwner,
              readTarget: async (_session, reservationId, options) => licensePass.ownerTermsTarget(sessionContext, reservationId, options),
              previews: createD1AdminTermsPreviews(db),
              reissue: async ({ target, terms, reissueId }) => licensePass.ownerTermsReissue(sessionContext, { reservationId: target.reservationId, terms, reissueId }) });
            if (url.pathname.endsWith("/preview")) {
              if (!exactKeys(["reservationId", "terms"])) throw new ProviderError("LICENSE_PASS_REQUEST_INVALID", 400);
              result = await commands.preview(sessionContext, body);
            } else {
              if (!exactKeys(["previewId", "confirm"])) throw new ProviderError("LICENSE_PASS_REQUEST_INVALID", 400);
              result = await commands.confirm(sessionContext, body);
            }
          }
        }
        json(res, 200, { version: 1, ...result }, requestId, allowedOrigin);
      } catch (error) {
        const code = typeof error?.code === "string" && /^[A-Z0-9_]{1,64}$/.test(error.code) ? error.code : "ADMIN_TOOLS_FAILED";
        json(res, Number.isInteger(error?.status) ? error.status : 503, errorBody(code), requestId, allowedOrigin);
      }
      return;
    }

    // The owner half. Same origin, method, and content-type gates as the other
    // account-scoped commands, because these read and change the tenant's own
    // pool. In fixture mode only the demo session may reach them, and it reaches
    // a separate in-memory instance with its own synthetic pool.
    if (url.pathname === LICENSE_PASS_LIST_ROUTE || url.pathname === LICENSE_PASS_CONFIG_ROUTE || url.pathname === LICENSE_PASS_ACTIVITY_ROUTE || url.pathname === LICENSE_PASS_ACTIVATE_ROUTE || url.pathname === LICENSE_PASS_RECONCILE_ROUTE) {
      const feature = fixtureRequest ? fixtureLicensePass : licensePass;
      try {
        if (!fixtureRequest && runtimeConfig.mode !== "live") throw new ProviderError("LIVE_MODE_REQUIRED", 503);
        if (fixtureRequest && !demoSessionForRequest) throw new ProviderError("DEMO_SESSION_REQUIRED", 503);
        if (!hostOrigin || (requestOrigin && requestOrigin !== hostOrigin) || req.headers["sec-fetch-site"] === "cross-site") throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
        if ([...url.searchParams.keys()].some(key => ![LICENSE_PASS_LIST_ROUTE, LICENSE_PASS_ACTIVITY_ROUTE].includes(url.pathname) || req.method !== "GET" || key !== "widgetId") || url.searchParams.getAll("widgetId").length > 1) throw new ProviderError("LICENSE_PASS_REQUEST_INVALID", 400);
        if (url.pathname === LICENSE_PASS_LIST_ROUTE && req.method === "GET") {
          const result = fixtureRequest ? presentFixtureLicensePass(await feature.ownerList(sessionContext, url.searchParams.get("widgetId"))) : await feature.ownerList(sessionContext, url.searchParams.get("widgetId"));
          json(res, 200, { version: 1, route: url.pathname, state: "ok", ...result, data: { ...result.data, ...(!fixtureRequest && licensePassAdminToolsEnabledFromEnv(env) ? { adminToolsEnabled: true } : {}), maintenance: { passWritesFrozen: licensePassWritesFrozen, issuingPaused: licensePassWritesFrozen } } }, requestId, allowedOrigin);
        } else if (url.pathname === LICENSE_PASS_ACTIVITY_ROUTE) {
          if (req.method !== "GET") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
          const result = await feature.ownerActivity(sessionContext, url.searchParams);
          json(res, 200, { version: 1, route: url.pathname, state: "ok", ...result }, requestId, allowedOrigin);
        } else if (url.pathname === LICENSE_PASS_CONFIG_ROUTE && req.method === "GET") {
          const result = await feature.ownerConfig(sessionContext);
          json(res, 200, { version: 1, route: url.pathname, state: "ok", ...result, maintenance: { passWritesFrozen: licensePassWritesFrozen, issuingPaused: licensePassWritesFrozen } }, requestId, allowedOrigin);
        } else {
          // One body read for the two commands. Both are same-origin POSTs from
          // the tenant's own dashboard, so the origin equality is required here
          // rather than merely checked.
          if (req.method !== "POST") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
          if (licensePassOwnerActivateBlockedDuringIssuingFreeze(env) && url.pathname === LICENSE_PASS_ACTIVATE_ROUTE) {
            throw new ProviderError("LICENSE_PASS_WRITES_FROZEN", 503);
          }
          if (requestOrigin !== hostOrigin) throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
          if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw new ProviderError("JSON_CONTENT_TYPE_REQUIRED", 415);
          const body = await readJsonBody(req, LICENSE_PASS_MAX_BODY_BYTES);
          const result = url.pathname === LICENSE_PASS_LIST_ROUTE
            ? await feature.ownerPassUpdate(sessionContext, body)
            : url.pathname === LICENSE_PASS_CONFIG_ROUTE
            ? await feature.ownerUpdate(sessionContext, body)
            : url.pathname === LICENSE_PASS_RECONCILE_ROUTE
              ? await feature.ownerReconcile(sessionContext, body)
              : await feature.ownerActivate(sessionContext, body);
          json(res, 200, { version: 1, route: url.pathname, state: "ok", ...(fixtureRequest ? presentFixtureLicensePass(result) : result) }, requestId, allowedOrigin);
        }
      } catch (error) {
        const status = Number.isInteger(error?.status) ? error.status : 502;
        const code = typeof error?.code === "string" && /^[A-Z0-9_]{1,64}$/.test(error.code) ? error.code : "LICENSE_PASS_REQUEST_FAILED";
        if (status >= 500) {
          // Code and route only. Request bodies, tokens, wallets, and messages
          // stay out of the log.
          console.error(JSON.stringify({ event: "license_pass_owner_request_failed", code, status, route: url.pathname }));
        }
        json(res, status, errorBody(code), requestId, allowedOrigin);
      }
      return;
    }

    const appRoute = APP_READ_ROUTES[url.pathname];
    if (!appRoute) {
      json(res, 404, errorBody("APP_ROUTE_NOT_FOUND"), requestId, allowedOrigin);
      return;
    }

    if (req.method !== "GET") {
      json(res, 405, errorBody("READ_ONLY_ROUTE"), requestId, allowedOrigin);
      return;
    }

    // Prevent client-controlled subject selectors from crossing the BFF.
    if (["owner", "wallet", "walletAddress", "user_id", "userId"].some((key) => url.searchParams.has(key))) {
      json(res, 400, errorBody("CLIENT_SUBJECT_SELECTOR_NOT_ALLOWED"), requestId, allowedOrigin);
      return;
    }

    if (fixtureRequest) {
      if (url.pathname === LICENSE_INVENTORY_BATCH_ROUTE) {
        // The fixture walks the same bounded-batch protocol the live route
        // speaks, at a deliberately small page size, so a local check exercises
        // the client's coordinator instead of a one-shot answer. The query is
        // parsed with the live parser, so a cursor the live route would refuse
        // fails here too, before any row is read.
        try {
          const inventoryFixture = demoSessionForRequest ? demoFixture : authenticatedFixture;
          const data = await fixtureLicenseInventoryBatch({
            params: url.searchParams,
            rows: inventoryFixture.licenses.list,
            projectLicense: fixtureDirectoryLicense,
            readIdentities: () => inventoryFixture.licenses.ids,
          });
          json(res, 200, assertAppEnvelope(url.pathname, { version: 1, route: url.pathname, state: "ok", data, sources: fixtureSourceStatus(url.pathname) }), requestId, allowedOrigin);
        } catch (error) {
          json(res, error.status ?? 500, errorBody(error.status ? error.code : "FIXTURE_SCHEMA_INVALID"), requestId, allowedOrigin);
        }
        return;
      }
      if (url.pathname === TASK_REPORT_ROUTE || url.pathname === TASK_ALLOCATIONS_ROUTE) {
        const fixtureRows = (demoSessionForRequest ? demoFixture : authenticatedFixture).rewards.allocations;
        const cacheKey = demoSessionForRequest ? "demo-task-report" : "fixture-task-report";
        const windowId = url.pathname === TASK_REPORT_ROUTE ? parseTaskReportQuery(url.searchParams) : null;
        const listQuery = url.pathname === TASK_ALLOCATIONS_ROUTE ? parseTaskListQuery(url.searchParams) : null;
        let data = url.pathname === TASK_REPORT_ROUTE ? readyWindow(cacheKey, windowId) : readyPage(cacheKey, listQuery);
        if (data.state !== "ready") {
          storeReadyReport(cacheKey, fixtureRows);
          data = url.pathname === TASK_REPORT_ROUTE ? readyWindow(cacheKey, windowId) : readyPage(cacheKey, listQuery);
        }
        json(res, 200, assertAppEnvelope(url.pathname, { version: 1, route: url.pathname, state: "ok", data, sources: fixtureSourceStatus(url.pathname) }), requestId, allowedOrigin);
        return;
      }
      if (url.pathname === DAILY_ALLOCATIONS_ROUTE) {
        // The fixture walks the same bounded-batch protocol the live route
        // speaks, at a deliberately small page size, so a local check exercises
        // the client's coordinator instead of a one-shot answer. The query is
        // parsed with the live parser, so a cursor the live route would refuse
        // fails here too, before any row is read.
        try {
          const data = demoSessionForRequest
            ? await demoDailyAllocationBatch(url.searchParams)
            : await fixtureDailyAllocationBatch(url.searchParams);
          json(res, 200, assertAppEnvelope(url.pathname, { version: 1, route: url.pathname, state: "ok", data, sources: fixtureSourceStatus(url.pathname) }), requestId, allowedOrigin);
        } catch (error) {
          json(res, error.status ?? 500, errorBody(error.status ? error.code : "FIXTURE_SCHEMA_INVALID"), requestId, allowedOrigin);
        }
        return;
      }
      try {
        if (demoSessionForRequest && url.pathname === "/api/licenses/history") {
          const licenseId = url.searchParams.get("licenseId");
          const rawDays = url.searchParams.get("days") ?? "30";
          if (url.searchParams.getAll("licenseId").length !== 1 || url.searchParams.getAll("days").length > 1 || !licenseId || !/^[A-Za-z0-9_-]{1,128}$/.test(licenseId) || !["1", "7", "30", "90", "365"].includes(rawDays)) throw new ProviderError("HISTORY_RANGE_INVALID", 400);
          const days = Number(rawDays);
          const license = demoFixture.licenses.list.find(row => row.id === licenseId);
          if (!license) throw new ProviderError("LICENSE_NOT_AVAILABLE", 404);
          const end = Math.floor(Date.now() / 86_400_000) * 86_400_000;
          const startDate = new Date(end - (days - 1) * 86_400_000).toISOString().slice(0, 10);
          const endDate = new Date(end).toISOString().slice(0, 10);
          const index = demoFixture.licenses.list.findIndex(row => row.id === licenseId);
          const scale = 0.74 + ((index % 7) * 0.06);
          const daily = demoFixture.statistics.licenseDaily.filter(row => row.date >= startDate && row.date <= endDate).map(row => ({ date: row.date, uptime: Math.max(0.7, Math.min(0.999, row.uptime - (index === 7 ? 0.1 : 0) + (index % 3) / 1000)), amountMicros: String(Math.round(row.sumMicros * scale)), allocationCount: Math.max(0, Math.round(row.allocationCount * scale)), buckets: row.buckets }));
          json(res, 200, { version: 1, route: url.pathname, state: "ok", data: { source: "synthetic-fixture", licenseId, startDate, endDate, days, daily, fetchedAt: new Date().toISOString() }, sources: [{ id: "licenses.ids", state: "ok" }, { id: "statistics.license-daily", state: "ok" }] }, requestId, allowedOrigin);
        } else if (demoSessionForRequest && url.pathname === "/api/licenses/management") {
          const licenseId = url.searchParams.get("licenseId");
          const page = url.searchParams.get("page");
          if (url.searchParams.getAll("licenseId").length !== 1 || url.searchParams.getAll("page").length !== 1 || !licenseId || !/^[A-Za-z0-9_-]{1,128}$/.test(licenseId) || !page || !/^[1-9]\d{0,3}$/.test(page)) throw new ProviderError("LICENSE_MANAGEMENT_QUERY_INVALID", 400);
          const license = demoFixture.licenses.list.find(row => row.id === licenseId);
          if (!license) throw new ProviderError("LICENSE_NOT_AVAILABLE", 404);
          json(res, 200, { version: 1, route: url.pathname, state: "ok", data: { source: "synthetic-fixture", licenseId, alias: license.alias, isBound: license.isBound, isLeased: license.isLeased, lease: license.isLeased ? { startAt: license.createdAt, endAt: license.leaseTo, sharePercentage: 45, minUptimePercentage: 60 } : null, settings: { leaseDefaultSharePercentage: 45, leaseDefaultDurationMonths: 12, leaseDefaultMinUptimePercentage: 60, marketplaceOn: true }, observedAt: new Date().toISOString() }, sources: [{ id: "licenses.ids", state: "ok" }, { id: "licenses.list", state: "ok" }, { id: "licenses.settings", state: "ok" }, { id: "lease.id-by-license", state: "ok" }] }, requestId, allowedOrigin);
        } else if (demoSessionForRequest && url.pathname === "/api/statistics/earning-licenses") {
          if ([...url.searchParams.keys()].length) throw new ProviderError("READ_QUERY_NOT_ALLOWED", 400);
          const fetchedAt = new Date().toISOString();
          const startedAt = new Date(Date.now() - 30 * 86_400_000).toISOString();
          const history = demoFixture.rewards.dailyStatistics.map(row => ({ date: row.date, observedAt: fetchedAt, totalLicenses: 781, last24h: 781, last7Days: 781, last30Days: 781 }));
          json(res, 200, { version: 1, route: url.pathname, state: "ok", data: { source: "synthetic-fixture", totalLicenses: 781, last24h: 781, last7Days: 781, last30Days: 781, coverage: "complete", basis: "positive-net-rewards", startedAt, fetchedAt, history }, sources: [{ id: "licenses.ids", state: "ok" }, { id: "statistics.license-performance", state: "ok" }] }, requestId, allowedOrigin);
        } else if (demoSessionForRequest && url.pathname === "/api/statistics/fleet-performance") {
          if ([...url.searchParams.keys()].length) throw new ProviderError("READ_QUERY_NOT_ALLOWED", 400);
          const fetchedAt = new Date().toISOString();
          json(res, 200, { version: 1, route: url.pathname, state: "ok", data: { source: "synthetic-fixture", totalLicenses: 1000, coverage: "complete", startedAt: new Date(Date.now() - 30 * 86_400_000).toISOString(), fetchedAt, rows: demoFixture.statistics.licensePerformance, metadataCoverage: { groups: "complete" } }, sources: [{ id: "licenses.ids", state: "ok" }, { id: "statistics.license-performance", state: "ok" }] }, requestId, allowedOrigin);
        } else if (["/api/licenses/history", "/api/licenses/owner-rewards", "/api/licenses/management", "/api/statistics/earning-licenses", "/api/statistics/fleet-performance"].includes(url.pathname)) {
          json(res, 503, unavailableResponse(url.pathname, "real_account_required"), requestId, allowedOrigin);
        } else if (url.pathname === LICENSE_INVENTORY_ROUTE) {
          // The fixture answers the same complete-inventory shape the live route
          // does, from the fixture directory, so the client's cache and layout can
          // be exercised without a provider.
          const inventoryFixture = demoSessionForRequest ? demoFixture : authenticatedFixture;
          const licenseDirectory = demoSessionForRequest ? demoLicenseDirectory : fixtureLicenseDirectory;
          assertObservedRouteShape("licenses.uno-summary", inventoryFixture.licenses.summary);
          assertObservedRouteShape("licenses.activation-credits", inventoryFixture.licenses.activationCredits);
          const snapshot = await licenseDirectory.snapshot(fixtureSession, url.searchParams);
          const building = snapshot.coverage.state === "building";
          const refreshing = snapshot.coverage.state === "complete" && snapshot.coverage.indexing !== undefined;
          const complete = !building && !refreshing && !snapshot.groupsError;
          const sources = fixtureSourceStatus(url.pathname).map((source) => {
            if (source.id === "licenses.groups" && snapshot.groupsError) return { ...source, state: "error", code: snapshot.groupsError };
            if (building && ["licenses.groups", "licenses.ids", "licenses.list"].includes(source.id)) return { ...source, state: "unavailable", code: "LICENSE_INVENTORY_BUILDING" };
            return source;
          });
          json(res, 200, {
            version: 1,
            route: url.pathname,
            state: complete ? "ok" : "partial",
            ...(complete ? {} : { reason: building ? "license_inventory_building" : refreshing ? "inventory_refreshing" : "some_sources_unavailable" }),
            data: {
              source: "synthetic-fixture",
              licenses: snapshot.licenses,
              summary: inventoryFixture.licenses.summary[0] ?? null,
              groups: snapshot.groups,
              groupsError: snapshot.groupsError ?? null,
              activationCredits: inventoryFixture.licenses.activationCredits,
              providerTotal: snapshot.coverage.providerTotal,
              indexedAt: snapshot.coverage.indexedAt,
              coverage: { ...snapshot.coverage, metadataComplete: complete },
              counts: snapshot.counts,
              ...(snapshot.delivery ? { delivery: snapshot.delivery } : {}),
              fetchedAt: new Date().toISOString(),
            },
            sources,
          }, requestId, allowedOrigin);
        } else if (url.pathname === LICENSE_INDEX_PROGRESS_ROUTE) {
          const data = await (demoSessionForRequest ? demoLicenseDirectory : fixtureLicenseDirectory).progress(fixtureSession, url.searchParams);
          json(res, 200, { version: 1, route: url.pathname, state: "ok", data: { source: "synthetic-fixture", ...data, fetchedAt: new Date().toISOString() }, sources: fixtureSourceStatus(url.pathname) }, requestId, allowedOrigin);
        } else if ([LICENSE_DIRECTORY_SEARCH_ROUTE, LICENSE_DIRECTORY_GROUPS_ROUTE].includes(url.pathname)) {
          const data = url.pathname === LICENSE_DIRECTORY_SEARCH_ROUTE
            ? await (demoSessionForRequest ? demoLicenseDirectory : fixtureLicenseDirectory).search(fixtureSession, url.searchParams)
            : await (demoSessionForRequest ? demoLicenseDirectory : fixtureLicenseDirectory).groups(fixtureSession, url.searchParams);
          json(res, 200, { version: 1, route: url.pathname, state: "ok", data: { source: "synthetic-fixture", ...data, fetchedAt: new Date().toISOString() }, sources: fixtureSourceStatus(url.pathname) }, requestId, allowedOrigin);
        } else if (url.pathname === "/api/reference/bridge-config") {
          json(res, 200, availableResponse(url.pathname, "bridge.config", bridgeFixture), requestId, allowedOrigin);
        } else if (url.pathname === "/api/reference/kyc-countries") {
          json(res, 200, availableResponse(url.pathname, "kyc.countries", kycCountriesFixture), requestId, allowedOrigin);
        } else {
          fixtureResponse(url.pathname, res, requestId, allowedOrigin, demoSessionForRequest);
        }
      } catch (error) {
        json(res, 500, errorBody(error.message === "FIXTURE_ROUTE_NOT_AVAILABLE" ? "FIXTURE_ROUTE_NOT_AVAILABLE" : "FIXTURE_SCHEMA_INVALID"), requestId, allowedOrigin);
      }
      return;
    }

    if (["public", "live"].includes(runtimeConfig.mode) && appRoute.sources.length === 1 && VERIFIED_PUBLIC_ROUTE_CONTRACTS[appRoute.sources[0]]) {
      try {
        const sourceId = appRoute.sources[0];
        const result = await publicReadClient.read({ routeId: sourceId, requestId });
        json(res, 200, availableResponse(url.pathname, sourceId, result.body), requestId, allowedOrigin);
      } catch (error) {
        const status = error instanceof BffError ? error.status : 502;
        const code = error instanceof BffError ? error.code : "UPSTREAM_READ_FAILED";
        json(res, status, errorBody(code), requestId, allowedOrigin);
      }
      return;
    }

    if (runtimeConfig.mode === "live" && !demoSessionForRequest) {
      try {
        if (!hostOrigin || req.headers["sec-fetch-site"] === "cross-site") throw new ProviderError("AUTH_ORIGIN_INVALID", 403);
        const session = await walletSessions.requireSession(sessionContext);
        authorizeAccount(session, "account.read");
        const result = await liveData.load(url.pathname, sessionContext, url.searchParams, {
          background: work => scheduleLicenseIndexRefresh(req, work),
        });
        if (url.pathname === "/api/account/status" && result.data) result.data.leasePreferencesWritable = runtimeConfig.accountSettingsEnabled === true && ACCOUNT_SETTINGS_COMMAND.liveAccepted === true;
        json(res, result.state === "unavailable" ? 503 : 200, result, requestId, allowedOrigin);
      } catch (error) {
        json(res, error.status ?? 502, errorBody(error.code ?? "LIVE_READ_FAILED"), requestId, allowedOrigin);
      }
      return;
    }

    // The safe default deliberately does not call account APIs.
    json(res, 503, unavailableResponse(url.pathname), requestId, allowedOrigin);
  };

  const agentDemoEnabled = runtimeConfig.mode === "fixture" && runtimeConfig.demoSessionEnabled === true;
  const agentDatabase = d1DatabaseFromEnv(env);
  const readAgentRoute = createInternalReader({ handle: handleRequest, requests: agentRequests, origin: runtimeConfig.allowedOrigins[0], demo: agentDemoEnabled, extraPaths: LEASE_SURVEY_PATHS });
  const agentLeases = agentDatabase && agentConfig.enabled ? startOptional("agent_lease_review_unavailable", () => createLeaseReview({
    config: agentConfig,
    store: createAgentLeaseStore({ db: agentDatabase }),
    refKey: leaseRefKey(requireStorageKey(env)),
    audit: (eventType, accountId, metadata) => auditLog.record({ eventType, accountId, metadata }),
    provider: agentDemoEnabled ? createFixtureLeaseProvider({ readRoute: readAgentRoute }) : createLeaseProvider({
      readRoute: readAgentRoute,
      liveData,
      request: providerRequest,
      claimStatuses: createCcvClaimStatusResolver({ env, fetchImpl: upstreamFetch, now, bulk: true, timeoutMs: 15_000 }),
      claimAccountId: grokBroadcastConfig.allowedTenantId,
      licensePassIds: createD1GrokStaleRevokeStore({ db: agentDatabase }).licensePassLicenseIds,
      sessionProof: (accountId, session) => walletSessions.tenantSessionProof(accountId, session),
      writable: env.UNETWORK_LIVE_MUTATIONS === "1",
    }),
  })) : null;
  const agentService = createAgentService({
    config: agentConfig,
    store: agentDatabase ? createD1AgentStore({ db: agentDatabase, storageKey: requireStorageKey(env) }) : agentDemoEnabled ? createMemoryAgentStore() : null,
    contexts: agentContexts,
    sessions: walletSessions,
    authorizeAccount,
    assertTenantOwner,
    readRoute: readAgentRoute,
    messagingFor: principal => principal.session
      ? tenantMessagingFactory(agentMessagingSessions(principal.session))
      : createFixtureAgentMessaging({ readRoute: readAgentRoute }),
    uloReply: uloReplyAutomation,
    polishDraft: polishUloReplyDraft,
    normalizeMessageBody,
    leases: agentLeases,
    retrieveKnowledge: async (session, query) => retrieveKnowledge(await lunaKnowledge.snapshot(session), [{ body: query }]),
    verifyService: createAgentServiceVerifier({ oidc: agentConfig.oidc, fetchImpl: upstreamFetch }),
    auditLog,
    origin: runtimeConfig.allowedOrigins[0],
    demoEnabled: agentDemoEnabled,
  });

  const durableBffRequestHandler = async function durableBffRequestHandler(req, res) {
    let failure = null;
    let publish = null;
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    const authenticationRequest = pathname === "/api/session" || pathname.startsWith("/api/auth/");
    // License Pass uses direct, awaited D1 operations for its pool, admission,
    // reservation and settlement. Only tenant/session/audit adapters need the
    // lifecycle here; dashboard reports and scan queues are not dependencies.
    const publicPassRequest = isPublicLicensePassRequest(pathname);
    const scopedStorageRequest = authenticationRequest || publicPassRequest;
    const timedPassRequest = [LICENSE_PASS_REQUEST_ROUTE, LICENSE_PASS_CLAIM_ROUTE, LICENSE_PASS_REPLAY_ROUTE, LICENSE_PASS_REVOKE_ROUTE].includes(pathname);
    const startedAt = performance.now();
    try {
      await (scopedStorageRequest ? authStorage : storage).hydrate();
    } catch (error) {
      failure = error;
    }
    const hydratedAt = performance.now();
    if (!failure) {
      try {
        publish = await handleRequest(req, res);
      } catch (error) {
        failure = error;
      }
    }
    const handledAt = performance.now();
    try {
      // Always attempted, even when hydration or the handler failed, so a delta
      // queued earlier in this isolate is never stranded.
      await (scopedStorageRequest ? flushAuthStorage() : flushStorage());
    } catch (error) {
      failure ??= error;
    }
    if (timedPassRequest) {
      const finishedAt = performance.now();
      console.log(JSON.stringify({
        event: "license_pass_request_timing", route: pathname, method: req.method,
        status: failure ? 500 : res.statusCode,
        hydrateMs: Math.round(hydratedAt - startedAt),
        handlerMs: Math.round(handledAt - hydratedAt),
        flushMs: Math.round(finishedAt - handledAt),
        totalMs: Math.round(finishedAt - startedAt),
      }));
    }
    if (!failure) {
      if (typeof publish === "function") await publish();
      return;
    }
    if (!bufferedResponse && res.headersSent) {
      // `headersSent` is true on both runtimes once the handler calls `end()`,
      // but only the Cloudflare bridge buffers: `runNodeHandler` collects the
      // chunks and materialises the Response after this handler resolves. On a
      // runtime that has already put the bytes on the wire the response cannot
      // be replaced, so the failure has to be visible in the log rather than
      // silently reported as success. `createNodeRequestHandler`-style hosts
      // declare `bufferedResponse` when they can still replace it.
      console.error(JSON.stringify({ event: "durable_write_after_response", code: failure.code ?? failure.message ?? "unknown" }));
      return;
    }
    throw failure;
  };
  // In process only (server/agent/gateway.mjs): decides whether a browser
  // request may reach the agent. Same storage boundary as a request.
  const agentBoundary = async work => {
    await storage.hydrate();
    try { return await work(); }
    finally { await flushStorage(); }
  };
  durableBffRequestHandler.agentGateway = Object.freeze({
    demoEnabled: agentDemoEnabled,
    authorize: (context, request) => agentBoundary(() => agentService.authorizeGateway(context, request, { demo: agentDemoEnabled })),
    bind: (principal, conversation) => agentBoundary(() => agentService.bindConversation(principal, conversation)),
    archive: (principal, sessionId) => agentBoundary(() => agentService.archiveConversation(principal, sessionId)),
  });
  durableBffRequestHandler.automation = Object.freeze({
    async scheduled(controller = {}) {
      const startedAt = Date.now();
      for (const [step, purge] of [["knowledgePurge", () => knowledgeStore?.purgeExpired()], ["guidePurge", () => guideStore?.purgeExpired()]]) {
        try { await purge(); } catch (error) {
          const code = /^[A-Z0-9_:-]{1,96}$/.test(error?.code ?? "") ? error.code : "STEP_FAILED";
          console.error(JSON.stringify({ event: "automation_cron_step_failed", step, code }));
        }
      }
      await storage.hydrate();
      try {
        return await runAutomationScheduledSteps({ walletSessions, rewardAutomation, communityPlanner, licensePass, uloReplyAutomation, grokBroadcastAutomation, earlyMatch, scheduledTime: controller.scheduledTime ?? Date.now(), quarantineEnabled: env.NODEHUB_LICENSE_PASS_QUARANTINE_RECONCILE === "1", startedAt });
      }
      finally { await flushStorage(); }
    },
    async markDeadLettered(workId) {
      await storage.hydrate();
      try { await rewardReviewStore.markDeadLettered?.({ workId }); } finally { await flushStorage(); }
    },
    async process(workId, options = {}) {
      if (workId.startsWith('work-license-pass-ready-')) return licensePass.processReadyLeaseJob(workId, options);
      await storage.hydrate();
      try {
        if (workId.startsWith('work-community-delivery-')) return await communityDelivery.process(workId);
        if (workId.startsWith('work-community-')) return await communityPlanner.process(workId);
        const work = await rewardReviewStore.getWork({ workId });
        if (work?.kind === "message_triage") {
          await messageScanStore.recoverStaleScheduledRun?.({ tenantId: work.tenantId });
          await messageScanStore.refreshActiveTenant?.({ tenantId: work.tenantId });
        }
        return await rewardAutomation.processWork(workId, options);
      }
      finally { await flushStorage(); }
    },
  });
  return durableBffRequestHandler;
}

/**
 * Node host for the same handler. The Worker uses `createBffRequestHandler`
 * directly and `runNodeHandler` awaits it.
 *
 * `node:http` ignores the promise a listener returns, so a rejection from the
 * durable boundary would become an unhandled rejection and leave the client
 * hanging. This adapter turns it into a response, matching the Worker's opaque
 * failure body.
 */
export function createBffServer(options = {}) {
  const handler = createBffRequestHandler(options);
  return createServer((req, res) => {
    handler(req, res).catch((error) => {
      console.error(JSON.stringify({ event: "bff_request_failed", code: error?.code ?? error?.message ?? "unknown" }));
      if (res.headersSent) { res.destroy?.(); return; }
      res.statusCode = 500;
      res.setHeader("content-type", "application/json");
      res.setHeader("cache-control", "no-store");
      res.setHeader("x-content-type-options", "nosniff");
      res.end(JSON.stringify(errorBody("INTERNAL_SERVER_ERROR")));
    });
  });
}

export function startBffServer({ port = Number(process.env.PORT ?? 8787), host = "127.0.0.1", ...options } = {}) {
  const env = options.env ?? process.env;
  const configured = options.config ?? configFromEnv(env);
  const config = { ...configured, demoSessionEnabled: configured.demoSessionEnabled === true && isLoopbackHost(host) };
  const server = createBffServer({ ...options, config });
  return new Promise((resolve) => {
    server.listen(port, host, () => resolve({ server, port, host }));
  });
}
