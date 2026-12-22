import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {localGraph} from './context72-production-preservation.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const unboundStock=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-unbound-stock-delta.json',import.meta.url)));
assert.equal(unboundStock.baselineSource,'8232ecc941c4db6024ed295afbc1e873f03c875c');
assert.deepEqual(unboundStock.allowedPaths,['server/license-pass.mjs']);
assert.deepEqual(unboundStock.addedRuntimeFiles,[]);
const staleReport=JSON.parse(readFileSync(new URL('../docs/context72-production/grok-stale-lease-report-delta.json',import.meta.url)));
assert.equal(staleReport.baselineSource,'cce059fe55be5f8ccb1811ccb1954c680a8fcb70');
assert.deepEqual(staleReport.allowedPaths,['server/bff.mjs','server/grok-stale-lease-report.mjs','server/route-registry.mjs']);
assert.deepEqual(staleReport.addedRuntimeFiles,['server/grok-stale-lease-report.mjs']);
assert.deepEqual(staleReport.addedMigrations,[]);
assert.equal(staleReport.productionPackageSeal,false);
assert.equal(staleReport.productionDeploymentVerified,false);
assert.equal(staleReport.productionMigrationApplied,false);
const bulkStaleReport=JSON.parse(readFileSync(new URL('../docs/context72-production/grok-bulk-stale-lease-report-delta.json',import.meta.url)));
assert.equal(bulkStaleReport.baselineSource,'99b48be8292b48b97c8363bcda0635f2cbc4ca88');
assert.deepEqual(bulkStaleReport.allowedPaths,['server/bff.mjs','server/ccv-claim-status-client.mjs','server/live-data.mjs','server/route-registry.mjs']);
assert.deepEqual(bulkStaleReport.addedRuntimeFiles,['server/grok-bulk-stale-lease-report.mjs','server/storage/d1-grok-bulk-stale-report-store.mjs']);
assert.deepEqual(bulkStaleReport.addedMigrations.map(migration=>migration.path),['migrations/0064_grok_bulk_stale_lease_report.sql']);
for(const migration of bulkStaleReport.addedMigrations) assert.equal(createHash('sha256').update(readFileSync(new URL('../'+migration.path,import.meta.url))).digest('hex'),migration.sha256);
assert.equal(bulkStaleReport.productionPackageSeal,false);
assert.equal(bulkStaleReport.productionDeploymentVerified,false);
assert.equal(bulkStaleReport.productionMigrationApplied,false);
const widgetOverlap=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-widget-overlap-delta.json',import.meta.url)));
assert.equal(widgetOverlap.baselineSource,'30ac74550efa5fca28a1144ea429bc274f962a90');
assert.deepEqual(widgetOverlap.allowedPaths,['server/audit-log.mjs','server/license-pass-admission.mjs','server/license-pass.mjs','server/storage/d1-license-pass-store.mjs']);
assert.deepEqual(widgetOverlap.addedMigrations.map(migration=>migration.path),['migrations/0065_license_pass_widget_overlap.sql']);
for(const migration of widgetOverlap.addedMigrations) assert.equal(createHash('sha256').update(readFileSync(new URL('../'+migration.path,import.meta.url))).digest('hex'),migration.sha256);
assert.equal(widgetOverlap.productionPackageSeal,false);
assert.equal(widgetOverlap.productionDeploymentVerified,false);
assert.equal(widgetOverlap.productionMigrationApplied,false);
const originProxy=JSON.parse(readFileSync(new URL('../docs/context72-production/vercel-origin-proxy-delta.json',import.meta.url)));
const guideUploadLimit=JSON.parse(readFileSync(new URL('../docs/context72-production/guide-upload-vercel-limit-delta.json',import.meta.url)));
assert.equal(guideUploadLimit.baselineSource,'ba6edaf79986e09a685d69a4c5f6d8a09561ff55');
assert.deepEqual(guideUploadLimit.allowedPaths,['server/bff.mjs','server/luna-guides.mjs']);
assert.deepEqual(guideUploadLimit.addedRuntimeFiles,[]);
assert.deepEqual(guideUploadLimit.addedMigrations,[]);
assert.equal(guideUploadLimit.productionPackageSeal,false);
assert.equal(guideUploadLimit.productionDeploymentVerified,false);
assert.equal(guideUploadLimit.productionMigrationApplied,false);
const storageRekey=JSON.parse(readFileSync(new URL('../docs/context72-production/storage-rekey-delta.json',import.meta.url)));
assert.equal(storageRekey.baselineSource,'46ef8d46d7463ed8673f3fb4c59fc7545c05466d');
assert.deepEqual(storageRekey.allowedPaths,['server/bff.mjs','server/broadcast-community-production-api.mjs','server/owner-community-policy.mjs','server/owner-context72-broadcast-community-production-api.mjs','server/owner-manual-production-worker.mjs','server/production-config.mjs','server/storage-rekey.mjs','server/storage/cloudflare-crypto.mjs','server/storage/d1-auth-security-store.mjs','server/storage/d1-broadcast-community-store.mjs','server/storage/d1-community-generation-budget.mjs','server/storage/d1-earning-history-store.mjs','server/storage/d1-fleet-scan-store.mjs','server/storage/d1-lease-extension-store.mjs','server/storage/d1-license-index-store.mjs','server/storage/d1-license-pass-store.mjs','server/storage/d1-luna-guides.mjs','server/storage/d1-luna-knowledge.mjs','server/storage/d1-messaging-outbox.mjs','server/storage/d1-rekey.mjs','server/storage/d1-session-store.mjs','server/storage/d1-support-ai-settings.mjs','server/storage/d1-support-brain-store.mjs']);
assert.deepEqual(storageRekey.addedRuntimeFiles,['server/storage-rekey.mjs','server/storage/d1-rekey.mjs']);
assert.deepEqual(storageRekey.addedMigrations,[]);
assert.equal(storageRekey.productionPackageSeal,false);
assert.equal(storageRekey.productionDeploymentVerified,false);
assert.equal(storageRekey.productionMigrationApplied,false);
const vercelFunctions=JSON.parse(readFileSync(new URL('../docs/context72-production/vercel-functions-deployment-delta.json',import.meta.url)));
assert.equal(vercelFunctions.baselineSource,'fab0850b1c532e1c6ce1a432de4615b54bf76655');
assert.deepEqual(vercelFunctions.allowedPaths,['server/bff.mjs','server/production-config.mjs']);
assert.deepEqual(vercelFunctions.addedRuntimeFiles,[]);
assert.deepEqual(vercelFunctions.addedMigrations,[]);
assert.equal(vercelFunctions.productionPackageSeal,false);
assert.equal(vercelFunctions.productionDeploymentVerified,false);
assert.equal(vercelFunctions.productionMigrationApplied,false);
const grokHmacOverlap=JSON.parse(readFileSync(new URL('../docs/context72-production/grok-hmac-rotation-overlap-delta.json',import.meta.url)));
assert.equal(grokHmacOverlap.baselineSource,'72291a05d71a483d62750e539adcdf8792b88464');
assert.deepEqual(grokHmacOverlap.allowedPaths,['server/bff.mjs','server/ulo-reply-hmac.mjs']);
assert.deepEqual(grokHmacOverlap.addedRuntimeFiles,[]);
assert.deepEqual(grokHmacOverlap.addedMigrations,[]);
assert.equal(grokHmacOverlap.productionPackageSeal,false);
assert.equal(grokHmacOverlap.productionDeploymentVerified,false);
assert.equal(grokHmacOverlap.productionMigrationApplied,false);
const demoBilling=JSON.parse(readFileSync(new URL('../docs/context72-production/demo-billing-reads-delta.json',import.meta.url)));
assert.equal(demoBilling.baselineSource,'cd7b8519866d35bfb32ca312568959f41d962fb3');
assert.deepEqual(demoBilling.allowedPaths,['server/bff.mjs']);
assert.deepEqual(demoBilling.addedRuntimeFiles,[]);
assert.deepEqual(demoBilling.addedMigrations,[]);
assert.equal(demoBilling.productionPackageSeal,false);
assert.equal(demoBilling.productionDeploymentVerified,false);
assert.equal(demoBilling.productionMigrationApplied,false);
const nodehubAgent=JSON.parse(readFileSync(new URL('../docs/context72-production/nodehub-agent-delta.json',import.meta.url)));
assert.equal(nodehubAgent.baselineSource,'1bfdbef30843de3e9d9e189df3d76935370a30d3');
assert.deepEqual(nodehubAgent.allowedPaths,['server/audit-log.mjs','server/bff.mjs','server/durable-license-messaging.mjs','server/storage-rekey.mjs','server/ulo-reply-automation.mjs']);
assert.deepEqual(nodehubAgent.addedRuntimeFiles,['server/agent/config.mjs','server/agent/contexts.mjs','server/agent/oidc.mjs','server/agent/reads.mjs','server/agent/routes.mjs','server/agent/service.mjs','server/agent/store.mjs']);
assert.deepEqual(nodehubAgent.addedMigrations.map(migration=>migration.path),['migrations/0066_agent.sql']);
for(const migration of nodehubAgent.addedMigrations) assert.equal(createHash('sha256').update(readFileSync(new URL('../'+migration.path,import.meta.url))).digest('hex'),migration.sha256);
assert.equal(nodehubAgent.productionPackageSeal,false);
assert.equal(nodehubAgent.productionDeploymentVerified,false);
assert.equal(nodehubAgent.productionMigrationApplied,false);
const draftsGateway=JSON.parse(readFileSync(new URL('../docs/context72-production/drafts-on-gateway-delta.json',import.meta.url)));
assert.equal(draftsGateway.baselineSource,'380ded43707bcbacd519ca59bc2c32c967ae5a83');
assert.deepEqual(draftsGateway.allowedPaths,['server/ai-run-meter.mjs','server/bff.mjs','server/support-ai-settings.mjs','server/support-providers/openai-responses.mjs','server/support-reply-draft.mjs','server/ulo-reply-brain.mjs']);
assert.deepEqual(draftsGateway.addedRuntimeFiles,['server/support-gateway.mjs']);
assert.deepEqual(draftsGateway.addedMigrations,[]);
assert.equal(draftsGateway.productionPackageSeal,false);
assert.equal(draftsGateway.productionDeploymentVerified,false);
assert.equal(draftsGateway.productionMigrationApplied,false);
const queuedReplyTarget=JSON.parse(readFileSync(new URL('../docs/context72-production/queued-reply-target-delta.json',import.meta.url)));
assert.equal(queuedReplyTarget.baselineSource,'4d6b8fd01b93501a24aab85b58106432729538c4');
assert.deepEqual(queuedReplyTarget.allowedPaths,['server/ulo-reply-automation.mjs']);
assert.deepEqual(queuedReplyTarget.addedRuntimeFiles,[]);
assert.deepEqual(queuedReplyTarget.addedMigrations,[]);
assert.equal(queuedReplyTarget.productionPackageSeal,false);
assert.equal(queuedReplyTarget.productionDeploymentVerified,false);
assert.equal(queuedReplyTarget.productionMigrationApplied,false);
const leaseRefKeyring=JSON.parse(readFileSync(new URL('../docs/context72-production/lease-ref-keyring-delta.json',import.meta.url)));
assert.equal(leaseRefKeyring.baselineSource,'4e1fd573d3e6a2ebcc95b68f13a12fc8e7e83adf');
assert.deepEqual(leaseRefKeyring.allowedPaths,['server/agent/lease-store.mjs','server/bff.mjs']);
assert.deepEqual(leaseRefKeyring.addedRuntimeFiles,[]);
assert.deepEqual(leaseRefKeyring.addedMigrations,[]);
assert.equal(leaseRefKeyring.productionPackageSeal,false);
assert.equal(leaseRefKeyring.productionDeploymentVerified,false);
assert.equal(leaseRefKeyring.productionMigrationApplied,false);
const replyChecks=JSON.parse(readFileSync(new URL('../docs/context72-production/reply-checks-delta.json',import.meta.url)));
assert.equal(replyChecks.baselineSource,'f69fa53bac6b7bf3602c32278e2253c1c4d19392');
assert.deepEqual(replyChecks.allowedPaths,['server/support-claim-grounding.mjs','server/support-gateway.mjs','server/support-providers/openai-responses.mjs','server/support-reply-courtesy.mjs','server/typesafe-jev.mjs']);
assert.deepEqual(replyChecks.addedRuntimeFiles,[]);
assert.deepEqual(replyChecks.addedMigrations,[]);
assert.equal(replyChecks.productionPackageSeal,false);
assert.equal(replyChecks.productionDeploymentVerified,false);
assert.equal(replyChecks.productionMigrationApplied,false);
const agentLeaseReview=JSON.parse(readFileSync(new URL('../docs/context72-production/agent-lease-review-delta.json',import.meta.url)));
assert.equal(agentLeaseReview.baselineSource,'72f1d9fe28086160ad0f03e80b52ed65b6eab952');
assert.deepEqual(agentLeaseReview.allowedPaths,['server/agent/config.mjs','server/agent/routes.mjs','server/agent/service.mjs','server/audit-log.mjs','server/bff.mjs','server/storage/d1-grok-stale-revoke-store.mjs']);
assert.deepEqual(agentLeaseReview.addedRuntimeFiles,['server/agent/lease-provider.mjs','server/agent/lease-review.mjs','server/agent/lease-rules.mjs','server/agent/lease-store.mjs']);
assert.deepEqual(agentLeaseReview.addedMigrations.map(migration=>migration.path),['migrations/0067_agent_lease_review.sql']);
for(const migration of agentLeaseReview.addedMigrations) assert.equal(createHash('sha256').update(readFileSync(new URL('../'+migration.path,import.meta.url))).digest('hex'),migration.sha256);
assert.equal(agentLeaseReview.productionPackageSeal,false);
assert.equal(agentLeaseReview.productionDeploymentVerified,false);
assert.equal(agentLeaseReview.productionMigrationApplied,false);
const leaseReviewStepLimit=JSON.parse(readFileSync(new URL('../docs/context72-production/lease-review-step-limit-delta.json',import.meta.url)));
assert.equal(leaseReviewStepLimit.baselineSource,'53f2f0d8da4e3b269092852b92236003e7096659');
assert.deepEqual(leaseReviewStepLimit.allowedPaths,['server/agent/config.mjs','server/agent/lease-review.mjs','server/bff.mjs']);
assert.deepEqual(leaseReviewStepLimit.addedRuntimeFiles,[]);
assert.deepEqual(leaseReviewStepLimit.addedMigrations,[]);
assert.equal(leaseReviewStepLimit.productionPackageSeal,false);
assert.equal(leaseReviewStepLimit.productionDeploymentVerified,false);
assert.equal(leaseReviewStepLimit.productionMigrationApplied,false);
const fixtureSupportRunLimits=JSON.parse(readFileSync(new URL('../docs/context72-production/fixture-support-run-limits-delta.json',import.meta.url)));
assert.equal(fixtureSupportRunLimits.baselineSource,'8e7addccf1de62221acd8688bf2ea6af167406e6');
assert.deepEqual(fixtureSupportRunLimits.allowedPaths,['server/bff.mjs']);
assert.deepEqual(fixtureSupportRunLimits.addedRuntimeFiles,[]);
assert.deepEqual(fixtureSupportRunLimits.addedMigrations,[]);
assert.equal(fixtureSupportRunLimits.productionPackageSeal,false);
assert.equal(fixtureSupportRunLimits.productionDeploymentVerified,false);
assert.equal(fixtureSupportRunLimits.productionMigrationApplied,false);
const grokBroadcastLineBreaks=JSON.parse(readFileSync(new URL('../docs/context72-production/grok-broadcast-line-breaks-delta.json',import.meta.url)));
assert.equal(grokBroadcastLineBreaks.baselineSource,'b631e85de6268665faab93290bee26cd1947f334');
assert.deepEqual(grokBroadcastLineBreaks.allowedPaths,['server/grok-broadcast-style.mjs','server/messaging-mass-send.mjs']);
assert.deepEqual(grokBroadcastLineBreaks.addedRuntimeFiles,[]);
assert.deepEqual(grokBroadcastLineBreaks.addedMigrations,[]);
assert.equal(grokBroadcastLineBreaks.productionPackageSeal,false);
assert.equal(grokBroadcastLineBreaks.productionDeploymentVerified,false);
assert.equal(grokBroadcastLineBreaks.productionMigrationApplied,false);
const grokBroadcastConversationPaging=JSON.parse(readFileSync(new URL('../docs/context72-production/grok-broadcast-conversation-paging-delta.json',import.meta.url)));
assert.equal(grokBroadcastConversationPaging.baselineSource,'93b3b840213b13513124b7056d7b20185037cbef');
assert.deepEqual(grokBroadcastConversationPaging.allowedPaths,['server/messaging-mass-send.mjs']);
assert.deepEqual(grokBroadcastConversationPaging.addedRuntimeFiles,[]);
assert.deepEqual(grokBroadcastConversationPaging.addedMigrations,[]);
assert.equal(grokBroadcastConversationPaging.productionPackageSeal,false);
assert.equal(grokBroadcastConversationPaging.productionDeploymentVerified,false);
assert.equal(grokBroadcastConversationPaging.productionMigrationApplied,false);
const uloReplyBroadcastNotAReply=JSON.parse(readFileSync(new URL('../docs/context72-production/ulo-reply-broadcast-not-a-reply-delta.json',import.meta.url)));
assert.equal(uloReplyBroadcastNotAReply.baselineSource,'b166b37419fb957736aa5c1734abacdeaaff409c');
assert.deepEqual(uloReplyBroadcastNotAReply.allowedPaths,['server/bff.mjs','server/route-registry.mjs','server/storage/d1-grok-broadcast-store.mjs','server/storage/d1-ulo-reply-store.mjs','server/ulo-reply-automation.mjs','server/ulo-reply-thread.mjs']);
assert.deepEqual(uloReplyBroadcastNotAReply.addedRuntimeFiles,[]);
assert.deepEqual(uloReplyBroadcastNotAReply.addedMigrations,[]);
assert.equal(uloReplyBroadcastNotAReply.productionPackageSeal,false);
assert.equal(uloReplyBroadcastNotAReply.productionDeploymentVerified,false);
assert.equal(uloReplyBroadcastNotAReply.productionMigrationApplied,false);
const wp1QueueHardening=JSON.parse(readFileSync(new URL('../docs/context72-production/wp1-queue-hardening-delta.json',import.meta.url)));
assert.equal(wp1QueueHardening.baselineSource,'0770230040640d401c54b74e84a6c6d031c0e51d');
assert.deepEqual(wp1QueueHardening.allowedPaths,['server/bff.mjs','server/license-pass.mjs','server/live-data.mjs','server/provider-http.mjs','server/reward-review-service.mjs','server/reward-review-store.mjs','server/runtime/cloudflare-runtime.mjs','server/storage/d1-license-pass-store.mjs','server/storage/d1-reward-review-store.mjs']);
assert.deepEqual(wp1QueueHardening.addedRuntimeFiles,[]);
assert.deepEqual(wp1QueueHardening.addedMigrations,[]);
assert.equal(wp1QueueHardening.productionPackageSeal,false);
assert.equal(wp1QueueHardening.productionDeploymentVerified,false);
assert.equal(wp1QueueHardening.productionMigrationApplied,false);
const automationReliability=JSON.parse(readFileSync(new URL('../docs/context72-production/automation-reliability-delta.json',import.meta.url)));
assert.equal(automationReliability.baselineSource,'56932dc954d4bf18ab299232b3c32b39e92a3c2c');
assert.deepEqual(automationReliability.allowedPaths,['server/bff.mjs','server/license-pass.mjs','server/ulo-reply-automation.mjs']);
assert.deepEqual(automationReliability.addedRuntimeFiles,[]);
assert.deepEqual(automationReliability.addedMigrations,[]);
assert.equal(automationReliability.productionPackageSeal,false);
assert.equal(automationReliability.productionDeploymentVerified,false);
assert.equal(automationReliability.productionMigrationApplied,false);
const earlyMatchWriteChurn=JSON.parse(readFileSync(new URL('../docs/context72-production/early-match-inventory-write-churn-delta.json',import.meta.url)));
assert.equal(earlyMatchWriteChurn.baselineSource,'56932dc954d4bf18ab299232b3c32b39e92a3c2c');
assert.deepEqual(earlyMatchWriteChurn.allowedPaths,['server/early-match-verify.mjs','server/storage/d1-early-match-inventory-store.mjs']);
assert.deepEqual(earlyMatchWriteChurn.addedRuntimeFiles,[]);
assert.deepEqual(earlyMatchWriteChurn.addedMigrations,[]);
assert.equal(earlyMatchWriteChurn.productionPackageSeal,false);
assert.equal(earlyMatchWriteChurn.productionDeploymentVerified,false);
assert.equal(earlyMatchWriteChurn.productionMigrationApplied,false);
const walletWriteChurn=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-wallet-write-churn-delta.json',import.meta.url)));
assert.equal(walletWriteChurn.baselineSource,'2230ffc');
assert.deepEqual(walletWriteChurn.allowedPaths,['server/storage/d1-license-pass-store.mjs']);
assert.deepEqual(walletWriteChurn.addedRuntimeFiles,[]);
assert.deepEqual(walletWriteChurn.addedMigrations,[]);
assert.equal(walletWriteChurn.productionPackageSeal,false);
assert.equal(walletWriteChurn.productionDeploymentVerified,false);
assert.equal(walletWriteChurn.productionMigrationApplied,false);
const uloReplyAuditCorrelation=JSON.parse(readFileSync(new URL('../docs/context72-production/ulo-reply-audit-correlation-id-delta.json',import.meta.url)));
assert.equal(uloReplyAuditCorrelation.baselineSource,'56932dc954d4bf18ab299232b3c32b39e92a3c2c');
assert.deepEqual(uloReplyAuditCorrelation.allowedPaths,['server/audit-log.mjs','server/ulo-reply-automation.mjs']);
assert.deepEqual(uloReplyAuditCorrelation.addedRuntimeFiles,[]);
assert.deepEqual(uloReplyAuditCorrelation.addedMigrations,[]);
assert.equal(uloReplyAuditCorrelation.productionPackageSeal,false);
assert.equal(uloReplyAuditCorrelation.productionDeploymentVerified,false);
assert.equal(uloReplyAuditCorrelation.productionMigrationApplied,false);
const grokLicenseMetrics=JSON.parse(readFileSync(new URL('../docs/context72-production/grok-license-metrics-delta.json',import.meta.url)));
assert.equal(grokLicenseMetrics.baselineSource,'d03f7a2a638babae370a987fbcb353339e644614');
assert.deepEqual(grokLicenseMetrics.allowedPaths,['server/bff.mjs','server/grok-license-metrics.mjs','server/live-data.mjs','server/route-registry.mjs']);
assert.deepEqual(grokLicenseMetrics.addedRuntimeFiles,['server/grok-license-metrics.mjs']);
assert.deepEqual(grokLicenseMetrics.addedMigrations,[]);
assert.equal(grokLicenseMetrics.productionPackageSeal,false);
assert.equal(grokLicenseMetrics.productionDeploymentVerified,false);
assert.equal(grokLicenseMetrics.productionMigrationApplied,false);
const previewDemo=JSON.parse(readFileSync(new URL('../docs/context72-production/preview-demo-delta.json',import.meta.url)));
assert.equal(previewDemo.baselineSource,'470056c00fa383f70d5fb7f505280ccd3f3269ad');
assert.deepEqual(previewDemo.allowedPaths,['server/bff.mjs','server/source-routes.mjs']);
assert.deepEqual(previewDemo.addedRuntimeFiles,[]);
assert.deepEqual(previewDemo.addedMigrations,[]);
assert.equal(previewDemo.productionPackageSeal,false);
assert.equal(previewDemo.productionDeploymentVerified,false);
assert.equal(previewDemo.productionMigrationApplied,false);
const protocolForwarding=JSON.parse(readFileSync(new URL('../docs/context72-production/protocol-forwarding-source-routes-delta.json',import.meta.url)));
assert.equal(protocolForwarding.baselineSource,'d03f7a2a638babae370a987fbcb353339e644614');
assert.deepEqual(protocolForwarding.allowedPaths,['server/source-routes.mjs']);
assert.deepEqual(protocolForwarding.addedRuntimeFiles,[]);
assert.deepEqual(protocolForwarding.addedMigrations,[]);
assert.equal(protocolForwarding.productionPackageSeal,false);
assert.equal(protocolForwarding.productionDeploymentVerified,false);
assert.equal(protocolForwarding.productionMigrationApplied,false);
assert.equal(originProxy.baselineSource,'83db5e28f30f8b2db018de15e406cd98f7414b7e');
assert.deepEqual(originProxy.allowedPaths,['server/runtime/cloudflare-runtime.mjs','server/runtime/origin-proxy.mjs']);
assert.deepEqual(originProxy.addedRuntimeFiles,['server/runtime/origin-proxy.mjs']);
assert.deepEqual(originProxy.addedMigrations,[]);
assert.equal(originProxy.productionPackageSeal,false);
assert.equal(originProxy.productionDeploymentVerified,false);
assert.equal(originProxy.productionMigrationApplied,false);
const staleRevoke=JSON.parse(readFileSync(new URL('../docs/context72-production/grok-stale-lease-revoke-delta.json',import.meta.url)));
assert.equal(staleRevoke.baselineSource,'868f39a5a0db69d3a758872fd301ef791f43a8c2');
assert.deepEqual(staleRevoke.allowedPaths,['server/bff.mjs','server/grok-stale-lease-report.mjs','server/route-registry.mjs']);
assert.deepEqual(staleRevoke.addedRuntimeFiles,['server/ccv-claim-status-client.mjs','server/grok-stale-lease-revoke.mjs','server/storage/d1-grok-stale-revoke-store.mjs']);
assert.deepEqual(staleRevoke.addedMigrations.map(migration=>migration.path),['migrations/0063_grok_stale_lease_revoke.sql']);
for(const migration of staleRevoke.addedMigrations) assert.equal(createHash('sha256').update(readFileSync(new URL('../'+migration.path,import.meta.url))).digest('hex'),migration.sha256);
assert.equal(staleRevoke.productionPackageSeal,false);
assert.equal(staleRevoke.productionDeploymentVerified,false);
assert.equal(staleRevoke.productionMigrationApplied,false);
const existingStock=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-existing-stock-delta.json',import.meta.url)));
const grokLeaseExtend=JSON.parse(readFileSync(new URL('../docs/context72-production/grok-lease-extend-delta.json',import.meta.url)));
const readyPoolAutomation=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-ready-pool-automation-delta.json',import.meta.url)));
assert.equal(existingStock.baselineSource,'b86b91abe468cd22480bc98e6ddaf7f910a948a7');
assert.deepEqual(existingStock.allowedPaths,["server/license-pass.mjs","server/license-pass-issuing-freeze.mjs","server/storage/d1-license-pass-store.mjs"]);
assert.deepEqual(existingStock.addedRuntimeFiles,[]);
const revertGraph=(graph,changes)=>{
 for(const [path,change] of Object.entries(changes??{})){
  if(change.before===null)delete graph[path];else graph[path]=change.before;
 }
 return graph;
};
const burstCapacity=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-burst-capacity-delta.json',import.meta.url)));
assert.equal(burstCapacity.baselineSource,'fef307f769f9d504e242199721d37883c148921a');
assert.equal(burstCapacity.productionDeploymentVerified,false);
assert.equal(burstCapacity.productionMigrationApplied,false);
const bulkPrepared=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-bulk-prepared-delta.json',import.meta.url)));
assert.equal(bulkPrepared.baselineSource,'923bade98f0be01f1cffb5b27e52a1f118d87e09');
assert.deepEqual(bulkPrepared.allowedPaths,['server/license-pass-bulk.mjs','server/license-pass-ready-create.mjs','server/license-pass.mjs','server/live-data.mjs','server/storage/d1-license-pass-store.mjs']);
assert.deepEqual(bulkPrepared.addedRuntimeFiles,['server/license-pass-bulk.mjs']);
assert.equal(bulkPrepared.productionDeploymentVerified,false);
assert.equal(bulkPrepared.productionMigrationApplied,false);
for(const migration of bulkPrepared.addedMigrations) assert.equal(createHash('sha256').update(readFileSync(new URL('../'+migration.path,import.meta.url))).digest('hex'),migration.sha256);
const post166=JSON.parse(readFileSync(new URL('../docs/context72-production/post-166-merged-main-snapshot-delta.json',import.meta.url)));
assert.equal(post166.baselineSource,'a950000c07de0279cfb36c56d224b8a99cb66965');
assert.equal(post166.baselineTree,'be8138715fc94e4b79a89864ec3a28aef1ea104c');
assert.equal(post166.scope,'source-only-post-166-merged-main-snapshot-unsealed');
assert.deepEqual(post166.allowedPaths,["server/audit-log.mjs","server/bff.mjs","server/lease-action-preview.mjs","server/lease-actions.mjs","server/license-pass-admin-terms.mjs","server/license-pass-admin-tools.mjs","server/license-pass-admission.mjs","server/license-pass-bulk.mjs","server/license-pass-operator-bulk-audited-create.mjs","server/license-pass-operator-bulk-audited-revoke.mjs","server/license-pass-operator-bulk-bind-targets.mjs","server/license-pass-operator-bulk-create.mjs","server/license-pass-operator-bulk-executor.mjs","server/license-pass-operator-bulk-revoke.mjs","server/license-pass-operator-bulk-rpc-batch.mjs","server/license-pass-operator-bulk-targets.mjs","server/license-pass-ops-alert.mjs","server/license-pass-provider.mjs","server/license-pass-reissue-provider.mjs","server/license-pass-reissue.mjs","server/license-pass-revoke.mjs","server/license-pass.mjs","server/live-data.mjs","server/provider-http.mjs","server/reward-review-service.mjs","server/runtime/cloudflare-runtime.mjs","server/source-routes.mjs","server/storage/d1-license-pass-admin-terms.mjs","server/storage/d1-license-pass-bulk-ledger.mjs","server/storage/d1-license-pass-operator-bulk-pacing.mjs","server/storage/d1-license-pass-store.mjs","server/storage/d1-session-store.mjs","server/wallet-session.mjs"]);
assert.deepEqual(post166.addedRuntimeFiles,["server/license-pass-admin-terms.mjs","server/license-pass-admin-tools.mjs","server/license-pass-operator-bulk-audited-create.mjs","server/license-pass-operator-bulk-audited-revoke.mjs","server/license-pass-operator-bulk-bind-targets.mjs","server/license-pass-operator-bulk-create.mjs","server/license-pass-operator-bulk-executor.mjs","server/license-pass-operator-bulk-revoke.mjs","server/license-pass-operator-bulk-rpc-batch.mjs","server/license-pass-operator-bulk-targets.mjs","server/license-pass-ops-alert.mjs","server/license-pass-reissue-provider.mjs","server/license-pass-reissue.mjs","server/license-pass-revoke.mjs","server/storage/d1-license-pass-admin-terms.mjs","server/storage/d1-license-pass-bulk-ledger.mjs","server/storage/d1-license-pass-operator-bulk-pacing.mjs"]);
assert.equal(post166.productionPackageSeal,false);
assert.equal(post166.productionDeploymentVerified,false);
assert.equal(post166.productionMigrationApplied,false);
for(const migration of post166.addedMigrations) assert.equal(createHash('sha256').update(readFileSync(new URL('../'+migration.path,import.meta.url))).digest('hex'),migration.sha256);
// Preserve the full historical checks against the exact pre-extraction graph.
function beforeRouteSplit(root, entry) {
  const graph = localGraph(root, entry);
  if (!graph["server/bff.mjs"]) return graph;
  const split = {
    "server/bff.mjs": "8efef5e48870e5f53b197d86cce99b82a4157188ff6128db390f116bcd356e22",
    "server/integration-token-route.mjs": "6a4e36a2c52bf6298e6af506ad6a35664fc1676b5096e02e761cce0459e68ca5",
    "server/license-command-route.mjs": "4123acc77e55c72c118e0540da4f3cd46aeced30b9768a9ee207613da2a0e2e1",
    "server/support-draft-route.mjs": "eafb4b93dfe4096dbd2db60486629cccac6d7f4fee6647ca6ae55f191b38d539"
};
  for (const [path, hash] of Object.entries(split)) {
    assert.equal(graph[path], hash, path);
    delete graph[path];
  }
  graph["server/bff.mjs"] = "34e4ca627969b3d01d3d15fc923b5ec58161e6893034b30c8b563682382f69d1";
  return graph;
}
const graphBeforeBulkStaleReport=(root,entry)=>revertGraph(revertGraph(revertGraph(revertGraph(revertGraph(revertGraph(revertGraph(revertGraph(revertGraph(revertGraph(revertGraph(revertGraph(revertGraph(revertGraph(revertGraph(revertGraph(revertGraph(revertGraph(revertGraph(revertGraph(revertGraph(revertGraph(revertGraph(revertGraph(revertGraph(revertGraph(beforeRouteSplit(root,entry),previewDemo.graphs[entry]),protocolForwarding.graphs[entry]),uloReplyAuditCorrelation.graphs[entry]),automationReliability.graphs[entry]),walletWriteChurn.graphs[entry]),earlyMatchWriteChurn.graphs[entry]),wp1QueueHardening.graphs[entry]),uloReplyBroadcastNotAReply.graphs[entry]),grokBroadcastConversationPaging.graphs[entry]),grokBroadcastLineBreaks.graphs[entry]),fixtureSupportRunLimits.graphs[entry]),replyChecks.graphs[entry]),leaseReviewStepLimit.graphs[entry]),leaseRefKeyring.graphs[entry]),agentLeaseReview.graphs[entry]),queuedReplyTarget.graphs[entry]),draftsGateway.graphs[entry]),nodehubAgent.graphs[entry]),demoBilling.graphs[entry]),grokHmacOverlap.graphs[entry]),vercelFunctions.graphs[entry]),storageRekey.graphs[entry]),guideUploadLimit.graphs[entry]),originProxy.graphs[entry]),widgetOverlap.graphs[entry]),bulkStaleReport.graphs[entry]);
const graphBeforeStaleRevoke=(root,entry)=>revertGraph(graphBeforeBulkStaleReport(root,entry),staleRevoke.graphs[entry]);
const graphBeforeStaleReport=(root,entry)=>revertGraph(graphBeforeStaleRevoke(root,entry),staleReport.graphs[entry]);
const graphBeforePost166=(root,entry)=>revertGraph(graphBeforeStaleReport(root,entry),post166.graphs[entry]);
const graphBeforeBulk=(root,entry)=>revertGraph(graphBeforePost166(root,entry),bulkPrepared.graphs[entry]);
const graphBeforeBurst=(root,entry)=>revertGraph(graphBeforeBulk(root,entry),burstCapacity.graphs[entry]);
const graphBeforeReadyPoolAutomation=(root,entry)=>revertGraph(graphBeforeBurst(root,entry),readyPoolAutomation.graphs[entry]);
const graphBeforeGrokLease=(root,entry)=>revertGraph(graphBeforeReadyPoolAutomation(root,entry),grokLeaseExtend.graphs[entry]);
const graphBeforeUnboundStock=(root,entry)=>revertGraph(graphBeforeGrokLease(root,entry),unboundStock.graphs[entry]);
const graphBeforeExistingStock=(root,entry)=>revertGraph(graphBeforeUnboundStock(root,entry),existingStock.graphs[entry]);
const impeccableLayout=JSON.parse(readFileSync(new URL('../docs/context72-production/impeccable-dashboard-layout-delta.json',import.meta.url)));
assert.deepEqual(impeccableLayout.allowedPaths,['src/lib/dashboard-schema.mjs']);
assert.equal(impeccableLayout.baselineSource,'9c0b08225211330602baca9ce7e6a48d36f77999');
assert.equal(impeccableLayout.productionDeploymentVerified,false);
assert.equal(impeccableLayout.productionMigrationApplied,false);
assert.deepEqual(impeccableLayout.addedRuntimeFiles,[]);
assert.deepEqual(impeccableLayout.addedMigrations,[]);
const manifest=JSON.parse(readFileSync(new URL('../docs/context72-production/legacy-source-graphs.json',import.meta.url)));
const delta=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-reviewed-delta.json',import.meta.url)));
const manualDelta=JSON.parse(readFileSync(new URL('../docs/context72-production/messages-owner-manual-reviewed-delta.json',import.meta.url)));
assert.deepEqual(manualDelta.allowedPaths,['server/support-providers/owner-manual-openai-responses.mjs']);
assert.deepEqual(manualDelta.graphs['server/cloudflare-worker.mjs'],{},'general production runtime must remain unchanged');
const pilot=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-cap1-pilot-delta.json',import.meta.url)));
assert.equal(pilot.baselineSource,'4a8f4ef0c6cc56103b090c81c876d8f83dfba7b3');
assert.deepEqual(pilot.allowedPaths,['server/bff.mjs','server/license-pass.mjs','server/license-pass-policy.mjs','server/license-pass-cap1-pilot.mjs']);
const community=JSON.parse(readFileSync(new URL('../docs/context72-production/community-executor-reviewed-delta.json',import.meta.url)));
assert.equal(community.baselineSource,'945f49c0d2858e148c2ac53e9e02fae7146d7cf4');
assert.deepEqual(community.allowedPaths,['server/beta-policy.mjs','server/bff.mjs','server/broadcast-community.mjs','server/broadcast-community-policy.mjs','server/broadcast-community-knowledge.mjs','server/broadcast-community-delivery.mjs','server/broadcast-community-planner.mjs','server/storage/d1-broadcast-community-store.mjs','server/community-broadcast-template.mjs','server/community-context-window.mjs','server/community-production-executor.mjs']);
const recovery=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-interrupted-recovery-delta.json',import.meta.url)));
assert.equal(recovery.baselineSource,'8f20c45ec6c1449cef82982dfa52c4ad4dac4b77');
assert.deepEqual(recovery.allowedPaths,['server/license-pass.mjs','server/storage/d1-license-pass-store.mjs','server/source-routes.mjs']);
const timestampRecovery=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-provider-time-normalization-delta.json',import.meta.url)));
assert.equal(timestampRecovery.baselineSource,'bcf79f633030eeca3f5e0b20b1558b982292aefe');
assert.deepEqual(timestampRecovery.allowedPaths,['server/live-data.mjs']);
const replayOnly=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-replay-only-delta.json',import.meta.url)));
assert.equal(replayOnly.baselineSource,'eea4929698da5c491dd88c4faf3cac15ae328df2');
assert.equal(replayOnly.baselineTree,'e1ac9bcf3e303149cfc61bd6d7d94db3dafb3593');
assert.deepEqual(replayOnly.allowedPaths,['server/bff.mjs','server/license-pass.mjs']);
const mergedMain=JSON.parse(readFileSync(new URL('../docs/context72-production/current-main-graph-preservation-delta.json',import.meta.url)));
assert.equal(mergedMain.baselineSource,'195a138303c89c2227aa71d3b19a29d8291cf0b5');
assert.equal(mergedMain.baselineTree,'a942c09572c7f58ea37c58ef50adf12af73dff5a');
assert.deepEqual(mergedMain.allowedPaths,['server/luna-guides.mjs','server/luna-knowledge.mjs']);
const pr123Integration=JSON.parse(readFileSync(new URL('../docs/context72-production/pr123-current-main-integration-delta.json',import.meta.url)));
assert.equal(pr123Integration.baselineSource,'41fb8c9ff43a0bc36f34fb1447741f5f994749c5');
assert.equal(pr123Integration.baselineTree,'c2332b61b70fae5122fc7fd65e043594f551d4fe');
assert.equal(pr123Integration.scope,'source-only-current-main-overlay-unsealed');
assert.equal(pr123Integration.productionPackageSeal,false);
assert.equal(pr123Integration.productionDeploymentVerified,false);
assert.deepEqual(pr123Integration.allowedPaths,['server/bff.mjs','server/grok-broadcast-automation.mjs','server/license-broadcast.mjs','server/license-pass-inventory.mjs','server/license-pass-policy.mjs','server/license-pass.mjs','server/provider-http.mjs','server/reward-review-store.mjs','server/storage/d1-grok-broadcast-store.mjs','server/storage/d1-reward-review-store.mjs','server/wallet-session.mjs']);
const grokCronIsolation=JSON.parse(readFileSync(new URL('../docs/context72-production/grok-broadcast-cron-isolation-delta.json',import.meta.url)));
assert.equal(grokCronIsolation.baselineSource,'b0a30ba01ee2afcaad59dcbcc1d40cc99c4e8f80');
assert.deepEqual(grokCronIsolation.allowedPaths,['server/bff.mjs']);
const scalable=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-scalable-inventory-delta.json',import.meta.url)));
assert.equal(scalable.baselineSource,'867571be37c31072c5fc505bc851e864e104830a');
assert.equal(scalable.baselineTree,'76cd92c3ed10a5b8dbc2530426038ed1b5b4c868');
assert.deepEqual(scalable.allowedPaths,['server/audit-log.mjs','server/bff.mjs','server/license-directory.mjs','server/license-pass-inventory.mjs','server/license-pass-policy.mjs','server/license-pass.mjs','server/message-assist.mjs','server/license-broadcast.mjs','server/live-data.mjs','server/reward-review.mjs','server/reward-review-store.mjs','server/route-registry.mjs','server/wallet-session.mjs','server/storage/d1-session-store.mjs','server/storage/d1-license-pass-store.mjs','server/storage/d1-reward-review-store.mjs','server/storage/d1-ulo-reply-store.mjs','server/support-reply-draft.mjs','server/support-reply-policy.mjs','server/support-reply-style.mjs','server/ulo-reply-automation.mjs','server/ulo-reply-brain.mjs','server/ulo-reply-hmac.mjs','server/ulo-reply-policy.mjs','server/ulo-reply-style.mjs','server/ulo-reply-license-metrics.mjs','server/grok-broadcast-automation.mjs','server/grok-broadcast-style.mjs','server/storage/d1-grok-broadcast-store.mjs','server/support-target-evidence.mjs','server/support-providers/openai-responses.mjs','server/support-knowledge.mjs','support/knowledge/ccv-2026-09-29.json','support/knowledge/runtime-skill.json']);
const postPr83=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-post-pr83-review-fixes-delta.json',import.meta.url)));
const grokMassAudience=JSON.parse(readFileSync(new URL('../docs/context72-production/grok-mass-audience-delta.json',import.meta.url)));
const grokAudienceCheckFix=JSON.parse(readFileSync(new URL('../docs/context72-production/grok-audience-check-fix-delta.json',import.meta.url)));
const grokD1BoundParams=JSON.parse(readFileSync(new URL('../docs/context72-production/grok-d1-bound-params-delta.json',import.meta.url)));
const uloReplyPoll=JSON.parse(readFileSync(new URL('../docs/context72-production/ulo-reply-poll-delta.json',import.meta.url)));
const uloReplyPollerFixes=JSON.parse(readFileSync(new URL('../docs/context72-production/ulo-reply-poller-fixes-delta.json',import.meta.url)));
const walletDispenser=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-wallet-dispenser-delta.json',import.meta.url)));
const licensePassOnboarding=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-onboarding-delta.json',import.meta.url)));
const licensePassIssuingFreeze=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-issuing-freeze-delta.json',import.meta.url)));
const licensePassCreateInventory=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-create-inventory-delta.json',import.meta.url)));
const uloReplyNeedsReviewTone=JSON.parse(readFileSync(new URL('../docs/context72-production/ulo-reply-needs-review-tone-delta.json',import.meta.url)));
const uloReplyPendingRecentMessages=JSON.parse(readFileSync(new URL('../docs/context72-production/ulo-reply-pending-recent-messages-delta.json',import.meta.url)));
const leaseExtension=JSON.parse(readFileSync(new URL('../docs/context72-production/lease-extension-reviewed-delta.json',import.meta.url)));
const leaseManagementFacts=JSON.parse(readFileSync(new URL('../docs/context72-production/lease-management-facts-delta.json',import.meta.url)));
const licensePassAgentPrompt=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-agent-prompt-delta.json',import.meta.url)));
const licensePassEmbedEmail=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-embed-email-delta.json',import.meta.url)));
const licensePassIssuance=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-issuance-enable-delta.json',import.meta.url)));
const licensePassDemoDispenser=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-demo-dispenser-delta.json',import.meta.url)));
const licensePassOwnerCard=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-owner-card-delta.json',import.meta.url)));
const licensePassAmbiguousReconcile=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-ambiguous-reconcile-delta.json',import.meta.url)));
const earlyMatchVerify=JSON.parse(readFileSync(new URL('../docs/context72-production/early-match-verify-delta.json',import.meta.url)));
const licenseRevokePrep=JSON.parse(readFileSync(new URL('../docs/context72-production/license-revoke-prep-delta.json',import.meta.url)));
const licenseRevokeProduction=JSON.parse(readFileSync(new URL('../docs/context72-production/license-revoke-production-delta.json',import.meta.url)));
const publishedClaim=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-published-claim-delta.json',import.meta.url)));
assert.equal(publishedClaim.baselineSource,'25df84e0d7e289ec981171907d8a059629fc00e7');
assert.equal(publishedClaim.baselineTree,'7c8deb5f09c54f0f78e95c1bddea298dd08d3033');
assert.deepEqual(publishedClaim.allowedPaths,['server/bff.mjs','server/license-pass.mjs','server/license-pass-widget.mjs','server/storage/d1-license-pass-store.mjs','server/storage/d1-early-match-inventory-store.mjs']);
const issuanceTerms=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-issuance-terms-delta.json',import.meta.url)));
assert.equal(issuanceTerms.baselineSource,'799fc3ebe83f82ca319fc43ed7347daf7b4e352a');
assert.equal(issuanceTerms.baselineTree,'1b0e51fb7ca903fe1fdd2dc846ab8b566890da42');
assert.deepEqual(issuanceTerms.allowedPaths,['server/license-pass.mjs','server/license-pass-inventory.mjs','server/license-pass-group-overrides.mjs','server/license-pass-provider.mjs','server/storage/d1-license-pass-store.mjs']);
const unclaimedRevoke=JSON.parse(readFileSync(new URL('../docs/context72-production/unclaimed-lease-revoke-delta.json',import.meta.url)));
const earlyMatchResponse=JSON.parse(readFileSync(new URL('../docs/context72-production/early-match-response-shape-delta.json',import.meta.url)));
const stripeBilling=JSON.parse(readFileSync(new URL('../docs/context72-production/stripe-billing-readiness-delta.json',import.meta.url)));
const owaspAudit=JSON.parse(readFileSync(new URL('../docs/context72-production/owasp-audit-remediations-delta.json',import.meta.url)));
const billingOrdering=JSON.parse(readFileSync(new URL('../docs/context72-production/stripe-webhook-ordering-remediation-delta.json',import.meta.url)));
const securityRemediation=JSON.parse(readFileSync(new URL('../docs/context72-production/owasp-2025-security-remediation-delta.json',import.meta.url)));
const signedAutomation=JSON.parse(readFileSync(new URL('../docs/context72-production/signed-automation-replay-delta.json',import.meta.url)));
const retrievalScreening=JSON.parse(readFileSync(new URL('../docs/context72-production/retrieval-screening-followup-delta.json',import.meta.url)));
const uloRejectedDraft=JSON.parse(readFileSync(new URL('../docs/context72-production/ulo-rejected-draft-guard-delta.json',import.meta.url)));
const nodehubTiersBilling=JSON.parse(readFileSync(new URL('../docs/context72-production/nodehub-tiers-billing-delta.json',import.meta.url)));
const nodehubLiveBillingActivation=JSON.parse(readFileSync(new URL('../docs/context72-production/nodehub-live-billing-activation-delta.json',import.meta.url)));
const nodehubLiveCheckoutReservationRelease=JSON.parse(readFileSync(new URL('../docs/context72-production/nodehub-live-checkout-reservation-release-delta.json',import.meta.url)));
const grokBroadcastCloseWarning=JSON.parse(readFileSync(new URL('../docs/context72-production/grok-broadcast-close-warning-delta.json',import.meta.url)));
const grokBroadcastMassSend=JSON.parse(readFileSync(new URL('../docs/context72-production/grok-broadcast-mass-send-delta.json',import.meta.url)));
const grokBroadcastReadCap=JSON.parse(readFileSync(new URL('../docs/context72-production/grok-broadcast-read-cap-delta.json',import.meta.url)));
const earningsDailyAutomation=JSON.parse(readFileSync(new URL('../docs/context72-production/earnings-daily-automation-delta.json',import.meta.url)));
const earningsDailyDayFilter=JSON.parse(readFileSync(new URL('../docs/context72-production/earnings-daily-day-filter-delta.json',import.meta.url)));
const tasksAllocationRead=JSON.parse(readFileSync(new URL('../docs/context72-production/tasks-allocation-read-delta.json',import.meta.url)));
const taskTimeframe=JSON.parse(readFileSync(new URL('../docs/context72-production/tasks-timeframe-report-delta.json',import.meta.url)));
const taskStartup=JSON.parse(readFileSync(new URL('../docs/context72-production/tasks-startup-performance-delta.json',import.meta.url)));
const authIsolation=JSON.parse(readFileSync(new URL('../docs/context72-production/authentication-storage-isolation-delta.json',import.meta.url)));
const passLatency=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-latency-delta.json',import.meta.url)));
assert.deepEqual(passLatency.allowedPaths,['server/bff.mjs','server/live-data.mjs']);
assert.deepEqual(passLatency.addedRuntimeFiles,[]);
const issuancePointReads=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-issuance-point-read-delta.json',import.meta.url)));
assert.equal(issuancePointReads.baselineSource,'87f7df154f7354e8eae7167bed567b4c5968bd12');
assert.equal(issuancePointReads.scope,'source-only-license-pass-issuance-point-reads');
assert.equal(issuancePointReads.productionDeploymentVerified,false);
assert.deepEqual(issuancePointReads.allowedPaths,['server/license-pass.mjs','server/live-data.mjs']);
assert.deepEqual(issuancePointReads.addedRuntimeFiles,[]);
const claimJoin=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-claim-join-delta.json',import.meta.url)));
assert.equal(claimJoin.baselineSource,'fa6174462608af114903ca62eca77bce7cfd4111');
assert.equal(claimJoin.scope,'source-only-license-pass-claim-join');
assert.equal(claimJoin.productionDeploymentVerified,false);
assert.deepEqual(claimJoin.allowedPaths,['server/bff.mjs','server/license-pass.mjs','server/live-data.mjs','server/storage/d1-early-match-inventory-store.mjs','server/storage/d1-license-pass-store.mjs']);
assert.deepEqual(claimJoin.addedRuntimeFiles,[]);
const activationFence=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-activation-fence-delta.json',import.meta.url)));
assert.equal(activationFence.baselineSource,'e9e5ad95c93105d956e73d32e4a6712873a9faca');
assert.equal(activationFence.scope,'source-only-license-pass-activation-fence');
assert.equal(activationFence.productionDeploymentVerified,false);
assert.deepEqual(activationFence.allowedPaths,['server/license-pass.mjs','server/live-data.mjs','server/storage/d1-license-pass-store.mjs']);
assert.deepEqual(activationFence.addedRuntimeFiles,[]);
const readyPool=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-ready-lease-pool-delta.json',import.meta.url)));
assert.equal(readyPool.baselineSource,'3e99e884c57dcc739ef5c469c35d2949a45b189b');
assert.equal(readyPool.scope,'source-only-license-pass-ready-lease-pool');
assert.equal(readyPool.productionDeploymentVerified,false);
assert.deepEqual(readyPool.allowedPaths,['server/bff.mjs','server/license-pass.mjs','server/license-pass-policy.mjs','server/storage/d1-license-pass-store.mjs']);
assert.deepEqual(readyPool.addedRuntimeFiles,[]);
const graphBeforePass=(root,entry)=>{const graph=graphBeforeExistingStock(root,entry);for(const [path,change] of Object.entries(passLatency.graphs[entry]??{}))graph[path]=change.before;return graph;};
assert.deepEqual(authIsolation.allowedPaths,['server/bff.mjs','server/runtime/cloudflare-runtime.mjs']);
assert.deepEqual(authIsolation.addedRuntimeFiles,[]);
const graphBeforeAuth=(root,entry)=>{const graph=graphBeforePass(root,entry);for(const [path,change] of Object.entries(authIsolation.graphs[entry]??{}))graph[path]=change.before;return graph;};
assert.deepEqual(taskStartup.allowedPaths,['server/live-data.mjs','server/task-report.mjs']);
assert.deepEqual(taskStartup.addedRuntimeFiles,[]);
const localSourceGraphBeforeAudit=(entry,path)=>{
 const pinned=owaspAudit.graphs[entry]?.[path]?.before??billingOrdering.graphs[entry]?.[path]?.before??taskTimeframe.graphs[entry]?.[path]?.before;
 if(pinned) return pinned;
 // Files this claim-join delta changes, and that pass-latency/auth do not
 // rewind, still have to match the bytes those older deltas pinned.
 if(!passLatency.graphs[entry]?.[path] && !authIsolation.graphs[entry]?.[path] && claimJoin.graphs[entry]?.[path]?.before) return claimJoin.graphs[entry][path].before;
 return graphBeforeAuth(root,entry)[path];
};
const assertHistoricalCandidate=(entry,path,change,message)=>{
 if(grokBroadcastReadCap.graphs[entry]?.[path] || nodehubTiersBilling.graphs[entry]?.[path] || earningsDailyDayFilter.graphs[entry]?.[path] || tasksAllocationRead.graphs[entry]?.[path] || taskTimeframe.graphs[entry]?.[path]) assert.match(change.after,/^[0-9a-f]{64}$/,`${message} pins its exact intermediate source bytes before the following overlay`);
 else assert.equal(change.after,localSourceGraphBeforeAudit(entry,path),message);
};
assert.equal(unclaimedRevoke.baselineSource,'5726496e2deae0f4c972d76ecf8b1efa4aa9bbe5');
assert.equal(unclaimedRevoke.baselineTree,'2a4b36144a525caec1942404892d5faa7d7fde2a');
assert.deepEqual(unclaimedRevoke.allowedPaths,['server/lease-action-preview.mjs']);
assert.equal(earlyMatchResponse.baselineSource,'4852a9a2620bad6f3bf74223b543d708e81fd4db');
assert.equal(earlyMatchResponse.baselineTree,'0731f5a7f2862d32a2e17f7caad965664da7e8c9');
assert.deepEqual(earlyMatchResponse.allowedPaths,['server/early-match-verify.mjs']);
assert.equal(stripeBilling.baselineSource,'0551a05d9b9f21dd74c0af506459573d4d538100');
assert.equal(stripeBilling.baselineTree,'a89904c0638e6db25f23a38ea7655addbe3a1765');
assert.equal(stripeBilling.scope,'source-only-test-mode-billing-overlay-with-legacy-webhook-compatibility');
assert.deepEqual(stripeBilling.allowedPaths,['server/bff.mjs','server/billing-boundary.mjs','server/storage/d1-tenant-store.mjs','server/tenant-directory.mjs','server/stripe-billing.mjs','server/storage/stripe-checkout-reservation-store.mjs','migrations/0042_subscription_cancel_at_period_end.sql','migrations/0043_stripe_checkout_reservations.sql']);
assert.equal(owaspAudit.baselineSource,'18989983b264dfc044283abff3182d4a58ebeead');
assert.equal(owaspAudit.baselineTree,'ed2513ad2e93c781bee28ec5fcec5a7447eb64fb');
assert.equal(owaspAudit.scope,'source-only-owasp-audit-remediations');
assert.equal(owaspAudit.productionPackageSeal,false);
assert.equal(owaspAudit.productionDeploymentVerified,false);
assert.deepEqual(owaspAudit.allowedPaths,['server/audit-log.mjs','server/bff.mjs','server/support-brain.mjs','server/ulo-reply-automation.mjs']);
assert.equal(billingOrdering.baselineSource,'e5c90c2a67d24206464c18994036be9419c84ed8');
assert.equal(billingOrdering.baselineTree,'9667cfc84edb0ba8f20bdda32b921827f630790d');
assert.equal(billingOrdering.scope,'source-only-stripe-webhook-ordering-and-owner-approval-remediation');
assert.equal(billingOrdering.productionPackageSeal,false);
assert.equal(billingOrdering.productionDeploymentVerified,false);
assert.deepEqual(billingOrdering.allowedPaths,['server/bff.mjs','server/billing-boundary.mjs','server/grok-broadcast-automation.mjs','server/storage/d1-tenant-store.mjs','server/storage/grok-hmac-replay-store.mjs','server/stripe-billing.mjs','server/support-claim-grounding.mjs','server/tenant-directory.mjs','server/ulo-reply-automation.mjs','server/ulo-reply-hmac.mjs']);
assert.equal(securityRemediation.baselineSource,'d396c17c5f7f5d9a9e473327d09287eda63a76d9');
assert.equal(securityRemediation.baselineTree,'27f51e9b0b77f0a3b1d76e1db87acca5a898c0cc');
assert.equal(securityRemediation.scope,'source-only-owasp-web-and-llm-security-remediation');
assert.equal(securityRemediation.productionPackageSeal,false);
assert.equal(securityRemediation.productionDeploymentVerified,false);
assert.equal(securityRemediation.productionMigrationApplied,false);
assert.deepEqual(securityRemediation.allowedPaths,['server/bff.mjs','server/luna-knowledge.mjs','server/owner-manual-decision.mjs','server/prompt-injection.mjs','server/storage/cloudflare-crypto.mjs','server/storage/d1-auth-security-store.mjs','server/support-brain.mjs','server/support-providers/openai-responses.mjs','server/support-providers/owner-manual-openai-responses.mjs','server/typesafe-jev.mjs','server/wallet-session-store.mjs','server/wallet-session.mjs']);
assert.deepEqual(securityRemediation.addedRuntimeFiles,['server/prompt-injection.mjs','server/storage/d1-auth-security-store.mjs']);
assert.deepEqual(securityRemediation.addedMigrations,[{path:'migrations/0045_wallet_auth_security.sql',sha256:'e2473ebb6a7921426f5ffd88fab24e0954b75ebcdfe333df1baac2587a0a3001'}]);
for(const migration of securityRemediation.addedMigrations) {
 const bytes=readFileSync(new URL('../'+migration.path,import.meta.url));
 assert.equal(createHash('sha256').update(bytes).digest('hex'),migration.sha256,'wallet auth migration is pinned by exact bytes');
}
assert.equal(signedAutomation.baselineSource,'0fee2b33750148a690cddc5920c9f3b4c1018e74');
assert.equal(signedAutomation.baselineTree,'65c322707b6fcbe207189beaace4e8694f583f4c');
assert.equal(signedAutomation.scope,'source-only-signed-automation-replay-and-policy-quarantine');
assert.equal(signedAutomation.productionPackageSeal,false);
assert.equal(signedAutomation.productionDeploymentVerified,false);
assert.equal(signedAutomation.productionMigrationApplied,false);
assert.deepEqual(signedAutomation.allowedPaths,['server/bff.mjs','server/grok-broadcast-automation.mjs','server/ulo-reply-automation.mjs','server/ulo-reply-hmac.mjs']);
assert.equal(retrievalScreening.baselineSource,'0d7e6091275982817cd53423e1781d5234487c6d');
assert.equal(retrievalScreening.baselineTree,'9a082dcf79a9954764d03da7980f4343ad329b9b');
assert.equal(retrievalScreening.scope,'source-only-bounded-retrieval-screening-follow-up');
assert.equal(retrievalScreening.productionPackageSeal,false);
assert.equal(retrievalScreening.productionDeploymentVerified,false);
assert.equal(retrievalScreening.productionMigrationApplied,false);
assert.deepEqual(retrievalScreening.allowedPaths,['server/owner-manual-decision.mjs','server/support-brain.mjs','server/typesafe-jev.mjs']);
assert.deepEqual(retrievalScreening.addedRuntimeFiles,['server/retrieval-screening.mjs']);
assert.deepEqual(retrievalScreening.addedMigrations,[]);
assert.equal(uloRejectedDraft.baselineSource,'ec5bd2c99db3cea27fff50a0a6cc36900d6883b7');
assert.equal(uloRejectedDraft.baselineTree,'2882713ff37c82a5814986d57307523c2a49e1ff');
assert.equal(uloRejectedDraft.scope,'source-only-ulo-rejected-draft-restore-guard');
assert.equal(uloRejectedDraft.productionPackageSeal,false);
assert.equal(uloRejectedDraft.productionDeploymentVerified,false);
assert.equal(uloRejectedDraft.productionMigrationApplied,false);
assert.deepEqual(uloRejectedDraft.allowedPaths,['server/support-brain.mjs','server/ulo-reply-brain.mjs']);
assert.equal(nodehubTiersBilling.baselineSource,'fe1c2cb6844a63542eee02bef5ebd59f887553ca');
assert.equal(nodehubTiersBilling.baselineTree,'ef258ca45a1a43e00846916fae1755747ddbc6f5');
assert.equal(nodehubTiersBilling.scope,'source-only-nodehub-tiers-ai-meter-and-stripe-billing');
assert.equal(nodehubTiersBilling.productionPackageSeal,false);
assert.equal(nodehubTiersBilling.productionDeploymentVerified,false);
assert.equal(nodehubTiersBilling.productionMigrationApplied,false);
assert.deepEqual(nodehubTiersBilling.allowedPaths,['server/ai-run-meter.mjs','server/audit-log.mjs','server/bff.mjs','server/broadcast-community-production-api.mjs','server/entitlements.mjs','server/luna-guides.mjs','server/owner-context72-broadcast-community-production-api.mjs','server/owner-context72-owner-manual-api.mjs','server/owner-manual-api.mjs','server/storage/d1-ai-run-ledger.mjs','server/storage/d1-audit-store.mjs','server/storage/d1-support-brain-store.mjs','server/storage/d1-tenant-store.mjs','server/storage/stripe-checkout-reservation-store.mjs','server/stripe-billing.mjs','server/support-ai-settings.mjs','server/support-brain.mjs','server/support-providers/google-vision.mjs','server/support-providers/knowledge-extraction.mjs','server/support-providers/openai-responses.mjs','server/support-runs.mjs','server/tenant-directory.mjs','server/ulo-reply-automation.mjs','server/ulo-reply-brain.mjs']);
assert.deepEqual(nodehubTiersBilling.addedRuntimeFiles,['server/ai-run-meter.mjs','server/storage/d1-ai-run-ledger.mjs']);
assert.deepEqual(nodehubTiersBilling.addedMigrations,[{path:'migrations/0046_ai_run_reservations.sql',sha256:'4425a101695a2ddeacf889c3da8dafa334bf099cf525e0c249de8d282c93e524'}]);
for(const migration of nodehubTiersBilling.addedMigrations) {
 const bytes=readFileSync(new URL('../'+migration.path,import.meta.url));
 assert.equal(createHash('sha256').update(bytes).digest('hex'),migration.sha256,'AI reservation migration is pinned by exact bytes');
}
const context72CommunityEntry='server/owner-context72-community-worker.mjs';
const context72CommunityGraph=nodehubTiersBilling.graphs[context72CommunityEntry];
assert.ok(context72CommunityGraph,'the opt-in context72 community Worker has its own reviewed source graph');
for(const [path,change] of Object.entries(context72CommunityGraph)) {
 assert.ok(nodehubTiersBilling.allowedPaths.includes(path),'context72 community billing changes stay in the reviewed runtime');
 assert.equal(change.after,grokLeaseExtend.graphs[context72CommunityEntry]?.[path]?.before??graphBeforeBurst(root,context72CommunityEntry)[path]??null,'context72 community source bytes match the pinned candidate');
}
assert.equal(context72CommunityGraph['server/owner-context72-broadcast-community-production-api.mjs']?.before,'e4fc5f335e55582bf6dfe425a8bede316b879f714bf16a43aa824a8ab419fd53','context72 community API starts from the verified NodeHub baseline');
const ownerManualProductionEntry='server/owner-manual-production-worker.mjs';
const ownerManualProductionGraph=nodehubTiersBilling.graphs[ownerManualProductionEntry];
assert.ok(ownerManualProductionGraph,'the production owner-manual Worker pins both standard and context72 provider paths');
assert.deepEqual(Object.keys(ownerManualProductionGraph).sort(),['server/owner-context72-owner-manual-api.mjs','server/owner-manual-api.mjs','server/support-providers/google-vision.mjs']);
for(const [path,change] of Object.entries(ownerManualProductionGraph)) {
 assert.ok(nodehubTiersBilling.allowedPaths.includes(path),'owner-manual final-edge guards stay within the reviewed runtime');
 assert.match(change.before,/^[0-9a-f]{64}$/);
 assert.equal(change.after,grokLeaseExtend.graphs[ownerManualProductionEntry]?.[path]?.before??graphBeforeBurst(root,ownerManualProductionEntry)[path],'owner-manual final-edge guard sources match the exact candidate bytes');
}
assert.equal(ownerManualProductionGraph['server/owner-manual-api.mjs'].before,'eaa86986125cc11c93b009f4093b60d4250042cb508c0289986c98891d37e2ce');
assert.equal(ownerManualProductionGraph['server/owner-context72-owner-manual-api.mjs'].before,'bb3a9dd02304c8de72baa633615f6f7743cacb5c8140ad9856a75c2c2ff01fc0');
assert.equal(ownerManualProductionGraph['server/support-providers/google-vision.mjs'].before,'52ed4fdc8ef6dd2164d5d15944ce392a53ac5d65f506accf0c32aab1ea916a9a');
const previewConfig=readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8');
const isolatedPreviewConfig=previewConfig.match(/"previews"\s*:\s*\{\s*"vars"\s*:\s*\{[\s\S]*?\}\s*\}/)?.[0]??'';
assert.equal(createHash('sha256').update(isolatedPreviewConfig).digest('hex'),'1e36c077f85cf497bcf3dd7a8ad35501d4bea23ec289c4c577e31cf0e2da6487','production-only Wrangler settings must not alter the guarded preview environment');
assert.match(isolatedPreviewConfig,/"BFF_MODE"\s*:\s*"disabled"/);
assert.match(isolatedPreviewConfig,/"STRIPE_BILLING_MODE"\s*:\s*"disabled"/);
assert.match(isolatedPreviewConfig,/"UNETWORK_ALLOWED_ORIGINS"\s*:\s*"https:\/\/codex-ulo-rejected-draft-guard-nodehub\.nodehub-uno\.workers\.dev"/);
assert.doesNotMatch(isolatedPreviewConfig,/"d1_databases"|"queues"|"services"|"secrets"/);
assert.equal(licenseRevokeProduction.baselineSource,'68c71bf5acaa925b6b506af42f9b574fb4c694d0');
assert.equal(licenseRevokeProduction.baselineTree,'1985e385751b289c8c0cd1d54d235207d0c66907');
assert.deepEqual(licenseRevokeProduction.allowedPaths,['server/bff.mjs','server/lease-action-preview.mjs']);
assert.equal(licenseRevokePrep.baselineSource,'2c210054e9d08b89894728f3e54fb8ba0acbef25');
assert.equal(licenseRevokePrep.baselineTree,'ab88153148cb7e1e57ac5bfad39787ff87d0e9b1');
assert.deepEqual(licenseRevokePrep.allowedPaths,['server/audit-log.mjs','server/bff.mjs','server/lease-action-preview.mjs','server/lease-actions.mjs','server/license-pass-provider.mjs']);
assert.equal(licensePassAmbiguousReconcile.baselineSource,'4ad34e35dde69a7a68a33b98a9cecdfde58004c5');
assert.equal(licensePassAmbiguousReconcile.baselineTree,'367f7dc9a89d8ff0d4211abc3446160e93ca0bd8');
assert.deepEqual(licensePassAmbiguousReconcile.allowedPaths,['server/license-pass-provider.mjs','server/license-pass.mjs','server/live-data.mjs','server/provider-http.mjs','server/storage/d1-license-pass-store.mjs']);
assert.equal(licensePassIssuance.baselineSource,'3561f32992b643d476caed0fb0762f7391340fda');
assert.equal(licensePassIssuance.baselineTree,'f54b29c89abad77c00fa999a9844023f95bebb1d');
assert.deepEqual(licensePassIssuance.allowedPaths,['server/license-pass-provider.mjs','server/license-pass.mjs']);
assert.equal(licensePassDemoDispenser.baselineSource,'ac144b87a9541214afafce130fb009f94a386f8d');
assert.equal(licensePassDemoDispenser.baselineTree,'293d54a7c8f747f0a6180a7a318788e25c58a48e');
assert.deepEqual(licensePassDemoDispenser.allowedPaths,['server/bff.mjs','server/license-pass.mjs']);
assert.equal(licensePassOwnerCard.baselineSource,'419416c707303b95211fc2fc044677c59b095c4a');
assert.deepEqual(licensePassOwnerCard.allowedPaths,['server/license-pass.mjs']);
assert.deepEqual(walletDispenser.allowedPaths,['server/bff.mjs','server/license-pass-policy.mjs','server/license-pass-provider.mjs','server/license-pass.mjs','server/storage/d1-license-pass-store.mjs']);
assert.deepEqual(licensePassOnboarding.allowedPaths,['server/license-pass-widget.mjs']);
assert.equal(postPr83.baselineSource,'0b3d4d7abed939052a016f2f2bb9a92cc03016a5');
assert.equal(postPr83.baselineTree,'136a391426ffeab2419b88f065f40ac1f23606d1');
assert.equal(postPr83.scope,'source-and-additive-index-unsealed');
assert.equal(postPr83.productionPackageSeal,false);
assert.deepEqual(postPr83.allowedPaths,['migrations/0026_license_pass_reservation_license_lookup.sql','server/license-pass-group-overrides.mjs','server/license-pass-inventory.mjs','server/license-pass.mjs','server/storage/d1-license-pass-store.mjs','server/wallet-session.mjs']);
assert.equal(leaseExtension.baselineSource,'0c1fd6563eb834cc655d1f3eedd75281682c85ce');
assert.equal(leaseExtension.baselineTree,'fe48a02afa831a75bcf3dd10d445a1544acb0106');
assert.deepEqual(leaseExtension.allowedPaths,['migrations/0037_lease_extension_actions.sql','server/bff.mjs','server/lease-action-preview.mjs','server/lease-actions.mjs','server/storage/d1-lease-extension-store.mjs']);
assert.equal(leaseManagementFacts.baselineSource,'a96167966837fb0d64e04933ca2e44b24022dcbd');
assert.equal(leaseManagementFacts.baselineTree,'82d388864a4dbe8bfbcbab5873bf0ad6ed877e71');
assert.deepEqual(leaseManagementFacts.allowedPaths,['server/license-management.mjs','server/live-data.mjs']);
assert.equal(licensePassAgentPrompt.baselineSource,'3561f32992b643d476caed0fb0762f7391340fda');
assert.equal(licensePassAgentPrompt.baselineTree,'f54b29c89abad77c00fa999a9844023f95bebb1d');
assert.deepEqual(licensePassAgentPrompt.allowedPaths,['server/runtime/cloudflare-runtime.mjs']);
assert.equal(licensePassEmbedEmail.baselineSource,'1735893fd62f85bb00d64a1eed11508ccab7f256');
assert.equal(licensePassEmbedEmail.baselineTree,'e82e8c843bb08fb6f0469bc48ea1094fbe8e3acc');
assert.deepEqual(licensePassEmbedEmail.allowedPaths,['server/license-pass-widget.mjs']);
for(const migration of leaseExtension.addedMigrations) {
 const bytes=readFileSync(new URL('../'+migration.path,import.meta.url));
 assert.equal(createHash('sha256').update(bytes).digest('hex'),migration.sha256,'lease extension migration is pinned by exact bytes');
}
assert.deepEqual(postPr83.addedRuntimeFiles,['server/license-pass-group-overrides.mjs']);
assert.deepEqual(postPr83.addedMigrations,[{path:'migrations/0026_license_pass_reservation_license_lookup.sql',sha256:'9498674f0da47a518ada10360ab0607ee3edcb5c9f5fad3939bafd697471bbce'}]);
for(const migration of postPr83.addedMigrations) {
 const bytes=readFileSync(new URL('../'+migration.path,import.meta.url));
 assert.equal(createHash('sha256').update(bytes).digest('hex'),migration.sha256,'the additive lookup index migration is pinned by exact bytes');
}
for(const migration of grokMassAudience.addedMigrations) {
 const bytes=readFileSync(new URL('../'+migration.path,import.meta.url));
 assert.equal(createHash('sha256').update(bytes).digest('hex'),migration.sha256,'the grok mass audience cache migration is pinned by exact bytes');
}
for(const migration of uloReplyPoll.addedMigrations) {
 const bytes=readFileSync(new URL('../'+migration.path,import.meta.url));
 assert.equal(createHash('sha256').update(bytes).digest('hex'),migration.sha256,'the ulo reply manual grok migration is pinned by exact bytes');
}
for(const migration of earlyMatchVerify.addedMigrations) {
 const bytes=readFileSync(new URL('../'+migration.path,import.meta.url));
 assert.equal(createHash('sha256').update(bytes).digest('hex'),migration.sha256,'the integration token migration is pinned by exact bytes');
}
assert.deepEqual(stripeBilling.addedMigrations,[
 {path:'migrations/0042_subscription_cancel_at_period_end.sql',sha256:stripeBilling.addedMigrations[0].sha256},
 {path:'migrations/0043_stripe_checkout_reservations.sql',sha256:stripeBilling.addedMigrations[1].sha256}
]);
for(const migration of stripeBilling.addedMigrations) {
 const bytes=readFileSync(new URL('../'+migration.path,import.meta.url));
 assert.equal(createHash('sha256').update(bytes).digest('hex'),migration.sha256,'Stripe billing migration is pinned by exact bytes');
}
assert.equal(nodehubLiveBillingActivation.baselineSource,'5e80839fe2b0cd863d76fae606b95371f5b9a6c5');
assert.equal(nodehubLiveBillingActivation.baselineTree,'287984a368592680af6b9bbb269778782f3a6177');
assert.equal(nodehubLiveBillingActivation.productionPackageSeal,false);
assert.equal(nodehubLiveBillingActivation.productionDeploymentVerified,false);
assert.equal(nodehubLiveBillingActivation.productionMigrationApplied,false);
assert.equal(nodehubLiveCheckoutReservationRelease.baselineSource,'fd5f9cde9558315b623d0e4718856ee0301e39e1');
assert.equal(nodehubLiveCheckoutReservationRelease.baselineTree,'370997e832d8b1a337a0c4cd426262bd5795fb97');
assert.equal(nodehubLiveCheckoutReservationRelease.scope,'source-only-live-checkout-reservation-release-retryability');
assert.equal(nodehubLiveCheckoutReservationRelease.productionPackageSeal,false);
assert.equal(nodehubLiveCheckoutReservationRelease.productionDeploymentVerified,false);
assert.equal(nodehubLiveCheckoutReservationRelease.productionMigrationApplied,false);
assert.deepEqual(nodehubLiveCheckoutReservationRelease.allowedPaths,['server/bff.mjs','server/stripe-billing.mjs']);
assert.deepEqual(nodehubLiveCheckoutReservationRelease.addedRuntimeFiles,[]);
assert.deepEqual(nodehubLiveCheckoutReservationRelease.addedMigrations,[]);
assert.deepEqual(nodehubLiveBillingActivation.addedMigrations,[
 {path:'migrations/0047_stripe_live_checkout_reservations.sql',sha256:nodehubLiveBillingActivation.addedMigrations[0].sha256}
]);
for(const migration of nodehubLiveBillingActivation.addedMigrations) {
 const bytes=readFileSync(new URL('../'+migration.path,import.meta.url));
 assert.equal(createHash('sha256').update(bytes).digest('hex'),migration.sha256,'live Checkout migration is pinned by exact bytes');
}
assert.deepEqual(billingOrdering.addedMigrations,[
 {path:'migrations/0044_grok_hmac_replay_guard.sql',sha256:billingOrdering.addedMigrations[0].sha256}
]);
for(const migration of billingOrdering.addedMigrations) {
 const bytes=readFileSync(new URL('../'+migration.path,import.meta.url));
 assert.equal(createHash('sha256').update(bytes).digest('hex'),migration.sha256,'webhook ordering remediation migration is pinned by exact bytes');
}
assert.equal(grokBroadcastMassSend.baselineSource,'f1d19580cc7b841112618e5c5ca49cc44c621090');
assert.equal(grokBroadcastMassSend.baselineTree,'1adb4642d31ab18a0690b52a43da4eaf2d925593');
assert.equal(grokBroadcastMassSend.productionPackageSeal,false);
assert.equal(grokBroadcastMassSend.productionDeploymentVerified,false);
assert.equal(grokBroadcastMassSend.productionMigrationApplied,false);
assert.deepEqual(grokBroadcastMassSend.allowedPaths,['server/bff.mjs','server/grok-broadcast-automation.mjs','server/license-broadcast.mjs','server/messaging-mass-send.mjs','server/storage/d1-grok-broadcast-store.mjs']);
assert.deepEqual(grokBroadcastMassSend.addedRuntimeFiles,['server/messaging-mass-send.mjs']);
assert.equal(grokBroadcastReadCap.baselineSource,'b11944c29ac3a35d2fdfff76ed039516baf67755');
assert.equal(grokBroadcastReadCap.baselineTree,'8e3169001d5a69d6bb88a94aa25234b0c1299b6b');
assert.equal(grokBroadcastReadCap.productionPackageSeal,false);
assert.equal(grokBroadcastReadCap.productionDeploymentVerified,false);
assert.equal(grokBroadcastReadCap.productionMigrationApplied,false);
assert.deepEqual(grokBroadcastReadCap.allowedPaths,['server/live-data.mjs','server/messaging-mass-send.mjs','server/provider-http.mjs','server/read-contracts.mjs']);
assert.deepEqual(grokBroadcastReadCap.addedRuntimeFiles,[]);
assert.deepEqual(grokBroadcastReadCap.addedMigrations,[]);
assert.deepEqual(grokBroadcastMassSend.addedMigrations,[{path:'migrations/0048_grok_broadcast_mass_send.sql',sha256:grokBroadcastMassSend.addedMigrations[0].sha256}]);
for(const migration of grokBroadcastMassSend.addedMigrations) {
 const bytes=readFileSync(new URL('../'+migration.path,import.meta.url));
 assert.equal(createHash('sha256').update(bytes).digest('hex'),migration.sha256,'broadcast mass-send migration is pinned by exact bytes');
}
for (const [entry,graph] of Object.entries(manifest.graphs)) {
 test('preserves legacy source graph except the pinned License Pass delta '+entry,()=>{
  const expected={...graph};
  for(const [path,change] of Object.entries(delta.graphs[entry])) {
   assert.equal(graph[path]??null,change.before,'delta must bind the unchanged deployed baseline');
   if(change.after===null) delete expected[path]; else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(manualDelta.graphs[entry])) {
   assert.ok(manualDelta.allowedPaths.includes(path),'only the reviewed private provider may change');
   assert.equal(expected[path]??null,change.before,'private delta must bind deployed production0a');
   if(change.after===null) delete expected[path]; else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(pilot.graphs[entry])) {
   assert.ok(pilot.allowedPaths.includes(path),'pilot cannot promote another feature graph');
   assert.equal(expected[path]??null,change.before,'pilot delta must bind the exact previously deployed graph');
   assert.match(change.after,/^[0-9a-f]{64}$/);
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(community.graphs[entry])) {
   assert.ok(community.allowedPaths.includes(path),'community cannot change another feature');
   assert.equal(expected[path]??null,change.before,'community delta binds exact production945');
   if(path==='server/beta-policy.mjs'){assert.equal(change.before,null);assert.equal(change.after,'be2c81eb3483d3f1c2d848dd21a2425b6646711169857441486c7dea162b7a99','new import retains exact945 beta policy bytes');}
   assert.match(change.after,/^[0-9a-f]{64}$/);expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(recovery.graphs[entry])) {
   assert.ok(recovery.allowedPaths.includes(path),'recovery cannot change another runtime feature');
   assert.equal(expected[path]??null,change.before,'recovery binds exact production8f20');
   assert.match(change.after,/^[0-9a-f]{64}$/);expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(timestampRecovery.graphs[entry]??{})) {
   assert.ok(timestampRecovery.allowedPaths.includes(path),'timestamp normalization changes only its provider boundary');
   assert.equal(expected[path]??null,change.before,'timestamp recovery binds exact PR81 production source');
   assert.match(change.after,/^[0-9a-f]{64}$/);expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(replayOnly.graphs[entry]??{})) {
   assert.ok(replayOnly.allowedPaths.includes(path),'replay validation changes only its two implementation files');
   assert.equal(expected[path]??null,change.before,'replay validation binds the exact eea4929 production source');
   assert.match(change.after,/^[0-9a-f]{64}$/);expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(mergedMain.graphs[entry]??{})) {
   assert.ok(mergedMain.allowedPaths.includes(path),'current main preservation is limited to its exact production graph delta');
   assert.equal(expected[path]??null,change.before,'current main delta starts from the recorded historical worker graph');
   assert.match(change.after,/^[0-9a-f]{64}$/);expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(scalable.graphs[entry]??{})) {
   assert.ok(scalable.allowedPaths.includes(path),'scalable inventory changes stay within the owner-bound pass runtime');
   assert.equal(expected[path]??null,change.before,'scalable inventory delta starts from the current reviewed replay/main source');
   assert.match(change.after,/^[0-9a-f]{64}$/,'historical scalable delta records the exact PR83 runtime bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(postPr83.graphs[entry]??{})) {
   assert.ok(postPr83.allowedPaths.includes(path),'post-PR83 follow-up delta stays within the reviewed License Pass runtime');
   assert.equal(expected[path]??null,change.before,'post-PR83 delta binds the exact merged source graph');
   if (!licensePassIssuingFreeze.graphs[entry]?.[path] && !licensePassCreateInventory.graphs[entry]?.[path] && !licensePassAmbiguousReconcile.graphs[entry]?.[path] && !earlyMatchVerify.graphs[entry]?.[path] && !licenseRevokePrep.graphs[entry]?.[path]) {
    if (!pr123Integration.graphs[entry]?.[path] && !publishedClaim.graphs[entry]?.[path] && !issuanceTerms.graphs[entry]?.[path] && !unclaimedRevoke.graphs[entry]?.[path]) assertHistoricalCandidate(entry,path,change,'post-PR83 delta binds the exact local source-only candidate bytes');
   }
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(grokMassAudience.graphs[entry]??{})) {
   assert.ok(grokMassAudience.allowedPaths.includes(path) || grokMassAudience.addedRuntimeFiles.includes(path),'grok mass audience delta stays within its reviewed runtime');
   assert.equal(expected[path]??null,change.before,'grok mass audience delta binds the exact merged source graph');
   if (!grokAudienceCheckFix.graphs[entry]?.[path] && !grokD1BoundParams.graphs[entry]?.[path] && !uloReplyPoll.graphs[entry]?.[path] && !uloReplyPollerFixes.graphs[entry]?.[path] && !uloReplyNeedsReviewTone.graphs[entry]?.[path] && !uloReplyPendingRecentMessages.graphs[entry]?.[path] && !licensePassAmbiguousReconcile.graphs[entry]?.[path] && !earlyMatchVerify.graphs[entry]?.[path] && !licenseRevokePrep.graphs[entry]?.[path]) {
    if (!pr123Integration.graphs[entry]?.[path] && !publishedClaim.graphs[entry]?.[path] && !issuanceTerms.graphs[entry]?.[path] && !unclaimedRevoke.graphs[entry]?.[path]) assertHistoricalCandidate(entry,path,change,'grok mass audience delta binds the exact local source-only candidate bytes');
   }
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(grokAudienceCheckFix.graphs[entry]??{})) {
   assert.ok(grokAudienceCheckFix.allowedPaths.includes(path) || grokAudienceCheckFix.addedRuntimeFiles.includes(path),'grok audience check fix delta stays within its reviewed runtime');
   assert.equal(expected[path]??null,change.before,'grok audience check fix delta binds the exact merged source graph');
   if (!grokD1BoundParams.graphs[entry]?.[path] && !uloReplyPoll.graphs[entry]?.[path] && !uloReplyPollerFixes.graphs[entry]?.[path] && !uloReplyNeedsReviewTone.graphs[entry]?.[path] && !uloReplyPendingRecentMessages.graphs[entry]?.[path] && !licensePassAmbiguousReconcile.graphs[entry]?.[path] && !earlyMatchVerify.graphs[entry]?.[path] && !licenseRevokePrep.graphs[entry]?.[path]) {
    if (!pr123Integration.graphs[entry]?.[path] && !publishedClaim.graphs[entry]?.[path] && !issuanceTerms.graphs[entry]?.[path] && !unclaimedRevoke.graphs[entry]?.[path]) assertHistoricalCandidate(entry,path,change,'grok audience check fix delta binds the exact local source-only candidate bytes');
   }
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(grokD1BoundParams.graphs[entry]??{})) {
   assert.ok(grokD1BoundParams.allowedPaths.includes(path) || grokD1BoundParams.addedRuntimeFiles.includes(path),'grok D1 bound params delta stays within its reviewed runtime');
   assert.equal(expected[path]??null,change.before,'grok D1 bound params delta binds the exact merged source graph');
   if (!uloReplyPoll.graphs[entry]?.[path] && !uloReplyPollerFixes.graphs[entry]?.[path] && !uloReplyNeedsReviewTone.graphs[entry]?.[path] && !uloReplyPendingRecentMessages.graphs[entry]?.[path] && !licensePassAmbiguousReconcile.graphs[entry]?.[path] && !earlyMatchVerify.graphs[entry]?.[path] && !licenseRevokePrep.graphs[entry]?.[path]) {
    if (!pr123Integration.graphs[entry]?.[path] && !publishedClaim.graphs[entry]?.[path] && !issuanceTerms.graphs[entry]?.[path] && !unclaimedRevoke.graphs[entry]?.[path]) assertHistoricalCandidate(entry,path,change,'grok D1 bound params delta binds the exact local source-only candidate bytes');
   }
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(uloReplyPoll.graphs[entry]??{})) {
   assert.ok(uloReplyPoll.allowedPaths.includes(path) || uloReplyPoll.addedRuntimeFiles.includes(path),'ulo reply poll delta stays within its reviewed runtime');
   assert.equal(expected[path]??null,change.before,'ulo reply poll delta binds the exact merged source graph');
   if (!uloReplyPollerFixes.graphs[entry]?.[path] && !uloReplyNeedsReviewTone.graphs[entry]?.[path] && !uloReplyPendingRecentMessages.graphs[entry]?.[path] && !licensePassIssuingFreeze.graphs[entry]?.[path] && !licensePassCreateInventory.graphs[entry]?.[path] && !licensePassAmbiguousReconcile.graphs[entry]?.[path] && !earlyMatchVerify.graphs[entry]?.[path] && !licenseRevokePrep.graphs[entry]?.[path] && !earningsDailyAutomation.graphs[entry]?.[path] && !earningsDailyDayFilter.graphs[entry]?.[path]) {
    if (!pr123Integration.graphs[entry]?.[path] && !publishedClaim.graphs[entry]?.[path] && !issuanceTerms.graphs[entry]?.[path] && !unclaimedRevoke.graphs[entry]?.[path]) assertHistoricalCandidate(entry,path,change,'ulo reply poll delta binds the exact local source-only candidate bytes');
   }
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(uloReplyPollerFixes.graphs[entry]??{})) {
   assert.ok(uloReplyPollerFixes.allowedPaths.includes(path) || uloReplyPollerFixes.addedRuntimeFiles.includes(path),'ulo reply poller fixes delta stays within its reviewed runtime');
   assert.equal(expected[path]??null,change.before,'ulo reply poller fixes delta binds the exact merged source graph');
   if (!uloReplyNeedsReviewTone.graphs[entry]?.[path] && !uloReplyPendingRecentMessages.graphs[entry]?.[path] && !licensePassAmbiguousReconcile.graphs[entry]?.[path] && !earlyMatchVerify.graphs[entry]?.[path] && !licenseRevokePrep.graphs[entry]?.[path]) {
    if (!pr123Integration.graphs[entry]?.[path] && !publishedClaim.graphs[entry]?.[path] && !issuanceTerms.graphs[entry]?.[path] && !unclaimedRevoke.graphs[entry]?.[path] && !uloRejectedDraft.graphs[entry]?.[path]) assertHistoricalCandidate(entry,path,change,'ulo reply poller fixes delta binds the exact local source-only candidate bytes');
   }
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(uloReplyNeedsReviewTone.graphs[entry]??{})) {
   assert.ok(uloReplyNeedsReviewTone.allowedPaths.includes(path),'ulo reply needs-review tone delta stays within its reviewed runtime');
   assert.equal(expected[path]??null,change.before,'ulo reply needs-review tone delta binds the exact merged source graph');
   if (!uloReplyPendingRecentMessages.graphs[entry]?.[path] && !licensePassAmbiguousReconcile.graphs[entry]?.[path] && !earlyMatchVerify.graphs[entry]?.[path] && !licenseRevokePrep.graphs[entry]?.[path]) {
    if (!pr123Integration.graphs[entry]?.[path] && !publishedClaim.graphs[entry]?.[path] && !issuanceTerms.graphs[entry]?.[path] && !unclaimedRevoke.graphs[entry]?.[path]) assertHistoricalCandidate(entry,path,change,'ulo reply needs-review tone delta binds the exact local source-only candidate bytes');
   }
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(walletDispenser.graphs[entry]??{})) {
   assert.ok(walletDispenser.allowedPaths.includes(path),'wallet dispenser delta stays within the reviewed License Pass runtime');
   assert.equal(expected[path]??null,change.before,'wallet dispenser delta binds the exact merged source graph');
   if (!uloReplyNeedsReviewTone.graphs[entry]?.[path] && !uloReplyPendingRecentMessages.graphs[entry]?.[path] && !licensePassIssuance.graphs[entry]?.[path] && !licensePassAmbiguousReconcile.graphs[entry]?.[path] && !earlyMatchVerify.graphs[entry]?.[path] && !licenseRevokePrep.graphs[entry]?.[path]) {
    if (!pr123Integration.graphs[entry]?.[path] && !publishedClaim.graphs[entry]?.[path] && !issuanceTerms.graphs[entry]?.[path] && !unclaimedRevoke.graphs[entry]?.[path]) assertHistoricalCandidate(entry,path,change,'wallet dispenser delta binds the exact local source-only candidate bytes');
   }
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(licensePassOnboarding.graphs[entry]??{})) {
   assert.ok(licensePassOnboarding.allowedPaths.includes(path),'license pass onboarding delta stays within the reviewed public widget runtime');
   assert.equal(expected[path]??null,change.before,'license pass onboarding delta binds the exact merged source graph');
   if (!licensePassIssuingFreeze.graphs[entry]?.[path] && !licensePassEmbedEmail.graphs[entry]?.[path] && !licensePassAmbiguousReconcile.graphs[entry]?.[path] && !earlyMatchVerify.graphs[entry]?.[path] && !licenseRevokePrep.graphs[entry]?.[path]) {
    if (!pr123Integration.graphs[entry]?.[path] && !publishedClaim.graphs[entry]?.[path] && !issuanceTerms.graphs[entry]?.[path] && !unclaimedRevoke.graphs[entry]?.[path]) assertHistoricalCandidate(entry,path,change,'license pass onboarding delta binds the exact local source-only candidate bytes');
   }
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(licensePassIssuingFreeze.graphs[entry]??{})) {
   assert.ok(licensePassIssuingFreeze.allowedPaths.includes(path) || licensePassIssuingFreeze.addedRuntimeFiles.includes(path),'issuing freeze delta stays within the reviewed License Pass runtime');
   assert.equal(expected[path]??null,change.before,'issuing freeze delta binds the exact merged source graph');
   if (!licensePassCreateInventory.graphs[entry]?.[path] && !licensePassAmbiguousReconcile.graphs[entry]?.[path] && !earlyMatchVerify.graphs[entry]?.[path] && !licenseRevokePrep.graphs[entry]?.[path]) {
    if (!pr123Integration.graphs[entry]?.[path] && !publishedClaim.graphs[entry]?.[path] && !issuanceTerms.graphs[entry]?.[path] && !unclaimedRevoke.graphs[entry]?.[path]) assertHistoricalCandidate(entry,path,change,'issuing freeze delta binds the exact local source-only candidate bytes');
   }
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(licensePassCreateInventory.graphs[entry]??{})) {
   assert.ok(licensePassCreateInventory.allowedPaths.includes(path),'create inventory delta stays within the reviewed License Pass runtime');
   assert.equal(expected[path]??null,change.before,'create inventory delta binds the exact merged source graph');
   if (!leaseExtension.graphs[entry]?.[path] && !leaseManagementFacts.graphs[entry]?.[path] && !licensePassIssuance.graphs[entry]?.[path] && !licensePassAmbiguousReconcile.graphs[entry]?.[path] && !earlyMatchVerify.graphs[entry]?.[path] && !licenseRevokePrep.graphs[entry]?.[path]) {
    if (!pr123Integration.graphs[entry]?.[path] && !publishedClaim.graphs[entry]?.[path] && !issuanceTerms.graphs[entry]?.[path] && !unclaimedRevoke.graphs[entry]?.[path]) assertHistoricalCandidate(entry,path,change,'create inventory delta binds the exact local source-only candidate bytes');
   }
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(leaseExtension.graphs[entry]??{})) {
   assert.ok(leaseExtension.allowedPaths.includes(path),'lease extension delta stays within its reviewed server runtime');
   assert.equal(expected[path]??null,change.before,'lease extension delta binds the exact preserved baseline source graph');
   if (!licensePassDemoDispenser.graphs[entry]?.[path] && !licensePassAmbiguousReconcile.graphs[entry]?.[path] && !earlyMatchVerify.graphs[entry]?.[path] && !licenseRevokePrep.graphs[entry]?.[path]) {
    if (!pr123Integration.graphs[entry]?.[path] && !publishedClaim.graphs[entry]?.[path] && !issuanceTerms.graphs[entry]?.[path] && !unclaimedRevoke.graphs[entry]?.[path]) assertHistoricalCandidate(entry,path,change,'lease extension delta binds the exact local source-only candidate bytes');
   }
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(leaseManagementFacts.graphs[entry]??{})) {
   assert.ok(leaseManagementFacts.allowedPaths.includes(path),'lease management facts delta stays within its reviewed server runtime');
   assert.equal(expected[path]??null,change.before,'lease management facts delta binds the exact preserved baseline source graph');
   if (!licensePassAmbiguousReconcile.graphs[entry]?.[path] && !earlyMatchVerify.graphs[entry]?.[path] && !licenseRevokePrep.graphs[entry]?.[path]) {
    if (!pr123Integration.graphs[entry]?.[path] && !publishedClaim.graphs[entry]?.[path] && !issuanceTerms.graphs[entry]?.[path] && !unclaimedRevoke.graphs[entry]?.[path]) assertHistoricalCandidate(entry,path,change,'lease management facts delta binds the exact local source-only candidate bytes');
   }
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(licensePassAgentPrompt.graphs[entry]??{})) {
   assert.ok(licensePassAgentPrompt.allowedPaths.includes(path),'license pass agent prompt delta stays within its reviewed server runtime');
   assert.equal(expected[path]??null,change.before,'license pass agent prompt delta binds the exact preserved baseline source graph');
   if (!licensePassAmbiguousReconcile.graphs[entry]?.[path] && !earlyMatchVerify.graphs[entry]?.[path] && !licenseRevokePrep.graphs[entry]?.[path]) {
    if (!pr123Integration.graphs[entry]?.[path] && !publishedClaim.graphs[entry]?.[path] && !issuanceTerms.graphs[entry]?.[path] && !unclaimedRevoke.graphs[entry]?.[path]) assertHistoricalCandidate(entry,path,change,'license pass agent prompt delta binds the exact local source-only candidate bytes');
   }
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(licensePassIssuance.graphs[entry]??{})) {
   assert.ok(licensePassIssuance.allowedPaths.includes(path),'license pass issuance delta stays within the wallet-inventory gate');
   assert.equal(expected[path]??null,change.before,'license pass issuance delta binds the exact preserved baseline source graph');
   if (!licensePassDemoDispenser.graphs[entry]?.[path] && !licensePassAmbiguousReconcile.graphs[entry]?.[path] && !earlyMatchVerify.graphs[entry]?.[path] && !licenseRevokePrep.graphs[entry]?.[path]) {
    if (!pr123Integration.graphs[entry]?.[path] && !publishedClaim.graphs[entry]?.[path] && !issuanceTerms.graphs[entry]?.[path] && !unclaimedRevoke.graphs[entry]?.[path]) assertHistoricalCandidate(entry,path,change,'license pass issuance delta binds the exact local source-only candidate bytes');
   }
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(licensePassEmbedEmail.graphs[entry]??{})) {
   assert.ok(licensePassEmbedEmail.allowedPaths.includes(path),'license pass embed email delta stays within the reviewed public widget runtime');
   assert.equal(expected[path]??null,change.before,'license pass embed email delta binds the exact preserved baseline source graph');
   if (!licensePassAmbiguousReconcile.graphs[entry]?.[path] && !earlyMatchVerify.graphs[entry]?.[path] && !licenseRevokePrep.graphs[entry]?.[path]) {
    if (!pr123Integration.graphs[entry]?.[path] && !publishedClaim.graphs[entry]?.[path] && !issuanceTerms.graphs[entry]?.[path] && !unclaimedRevoke.graphs[entry]?.[path]) assertHistoricalCandidate(entry,path,change,'license pass embed email delta binds the exact local source-only candidate bytes');
   }
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(licensePassDemoDispenser.graphs[entry]??{})) {
   assert.ok(licensePassDemoDispenser.allowedPaths.includes(path),'license pass demo dispenser delta stays within the synthetic demo runtime');
   assert.equal(expected[path]??null,change.before,'license pass demo dispenser delta binds the exact preserved baseline source graph');
   if (!licensePassOwnerCard.graphs[entry]?.[path] && !licensePassAmbiguousReconcile.graphs[entry]?.[path] && !earlyMatchVerify.graphs[entry]?.[path] && !licenseRevokePrep.graphs[entry]?.[path]) {
    if (!pr123Integration.graphs[entry]?.[path] && !publishedClaim.graphs[entry]?.[path] && !issuanceTerms.graphs[entry]?.[path] && !unclaimedRevoke.graphs[entry]?.[path]) assertHistoricalCandidate(entry,path,change,'license pass demo dispenser delta binds the exact local source-only candidate bytes');
   }
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(licensePassOwnerCard.graphs[entry]??{})) {
   assert.ok(licensePassOwnerCard.allowedPaths.includes(path),'license pass owner card delta stays within the owner list selection');
   assert.equal(expected[path]??null,change.before,'license pass owner card delta binds the exact preserved baseline source graph');
   if (!licensePassAmbiguousReconcile.graphs[entry]?.[path] && !earlyMatchVerify.graphs[entry]?.[path] && !licenseRevokePrep.graphs[entry]?.[path]) {
    if (!pr123Integration.graphs[entry]?.[path] && !publishedClaim.graphs[entry]?.[path] && !issuanceTerms.graphs[entry]?.[path] && !unclaimedRevoke.graphs[entry]?.[path]) assertHistoricalCandidate(entry,path,change,'license pass owner card delta binds the exact local source-only candidate bytes');
   }
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(licensePassAmbiguousReconcile.graphs[entry]??{})) {
   assert.ok(licensePassAmbiguousReconcile.allowedPaths.includes(path),'ambiguous reconcile delta stays within the reviewed License Pass runtime');
   assert.equal(expected[path]??null,change.before,'ambiguous reconcile delta binds the exact preserved baseline source graph');
   if (!pr123Integration.graphs[entry]?.[path] && !earlyMatchVerify.graphs[entry]?.[path] && !licenseRevokePrep.graphs[entry]?.[path]) if (!publishedClaim.graphs[entry]?.[path] && !issuanceTerms.graphs[entry]?.[path] && !unclaimedRevoke.graphs[entry]?.[path]) assertHistoricalCandidate(entry,path,change,'ambiguous reconcile delta binds the exact local source-only candidate bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(earlyMatchVerify.graphs[entry]??{})) {
   assert.ok(earlyMatchVerify.allowedPaths.includes(path) || earlyMatchVerify.addedRuntimeFiles.includes(path),'early match verify delta stays within its read-only runtime');
   assert.equal(expected[path]??null,change.before,'early match verify delta binds the exact preserved baseline source graph');
   if (!pr123Integration.graphs[entry]?.[path] && !licenseRevokePrep.graphs[entry]?.[path] && !earlyMatchResponse.graphs[entry]?.[path]) if (!publishedClaim.graphs[entry]?.[path] && !issuanceTerms.graphs[entry]?.[path] && !unclaimedRevoke.graphs[entry]?.[path]) assertHistoricalCandidate(entry,path,change,'early match verify delta binds the exact local source-only candidate bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(licenseRevokePrep.graphs[entry]??{})) {
   assert.ok(licenseRevokePrep.allowedPaths.includes(path),'license revoke prep delta stays within the owner revoke runtime');
   assert.equal(expected[path]??null,change.before,'license revoke prep delta binds the exact preserved baseline source graph');
   if (!pr123Integration.graphs[entry]?.[path] && !licenseRevokeProduction.graphs[entry]?.[path]) if (!publishedClaim.graphs[entry]?.[path] && !issuanceTerms.graphs[entry]?.[path] && !unclaimedRevoke.graphs[entry]?.[path]) assertHistoricalCandidate(entry,path,change,'license revoke prep delta binds the exact local source-only candidate bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(licenseRevokeProduction.graphs[entry]??{})) {
   assert.ok(licenseRevokeProduction.allowedPaths.includes(path),'production revoke delta stays within the owner end-lease runtime');
   assert.equal(expected[path]??null,change.before,'production revoke delta binds the exact preserved baseline source graph');
   if (!pr123Integration.graphs[entry]?.[path] && !publishedClaim.graphs[entry]?.[path] && !issuanceTerms.graphs[entry]?.[path] && !unclaimedRevoke.graphs[entry]?.[path]) assertHistoricalCandidate(entry,path,change,'production revoke delta binds the exact local source-only candidate bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(publishedClaim.graphs[entry]??{})) {
   assert.ok(publishedClaim.allowedPaths.includes(path),'published inventory claim delta stays within the license pass issuance runtime');
   assert.equal(expected[path]??null,change.before,'published inventory claim delta binds the exact preserved baseline source graph');
   if (!pr123Integration.graphs[entry]?.[path] && !issuanceTerms.graphs[entry]?.[path] && !unclaimedRevoke.graphs[entry]?.[path]) assertHistoricalCandidate(entry,path,change,'published inventory claim delta binds the exact local source-only candidate bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(issuanceTerms.graphs[entry]??{})) {
   assert.ok(issuanceTerms.allowedPaths.includes(path),'issuance terms delta stays within the license pass term runtime');
   assert.equal(expected[path]??null,change.before,'issuance terms delta binds the exact preserved baseline source graph');
   if (!pr123Integration.graphs[entry]?.[path] && !unclaimedRevoke.graphs[entry]?.[path]) assertHistoricalCandidate(entry,path,change,'issuance terms delta binds the exact local source-only candidate bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(unclaimedRevoke.graphs[entry]??{})) {
   assert.ok(unclaimedRevoke.allowedPaths.includes(path),'unclaimed revoke delta stays within the owner end-lease runtime');
   assert.equal(expected[path]??null,change.before,'unclaimed revoke delta binds the exact preserved baseline source graph');
   if (!pr123Integration.graphs[entry]?.[path]) assertHistoricalCandidate(entry,path,change,'unclaimed revoke delta binds the exact local source-only candidate bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(pr123Integration.graphs[entry]??{})) {
   assert.ok(pr123Integration.allowedPaths.includes(path),'PR 123 integration changes stay within its exact current-main overlay');
   assert.equal(expected[path]??null,change.before,'PR 123 integration overlay starts at the pinned current-main graph');
   assert.match(change.after,/^[0-9a-f]{64}$/,'PR 123 integration delta pins the exact merged source bytes');
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(grokCronIsolation.graphs[entry]??{})) {
   assert.ok(grokCronIsolation.allowedPaths.includes(path),'broadcast schedule isolation changes only the cron boundary');
   assert.equal(expected[path]??null,change.before,'broadcast schedule isolation starts from the PR 123 bff graph');
   assert.match(change.after,/^[0-9a-f]{64}$/,'broadcast schedule isolation records the exact source bytes before subsequent overlays');
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(earlyMatchResponse.graphs[entry]??{})) {
   assert.ok(earlyMatchResponse.allowedPaths.includes(path),'early-match response shape stays inside the verify runtime');
   assert.equal(expected[path]??null,change.before,'early-match response shape starts from the cached-snapshot verify graph');
   assertHistoricalCandidate(entry,path,change,'early-match response shape binds the exact local source bytes');
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(stripeBilling.graphs[entry]??{})) {
   assert.ok(stripeBilling.allowedPaths.includes(path),'Stripe billing changes stay within the authenticated billing runtime');
   assert.equal(expected[path]??null,change.before,'Stripe billing overlay starts from the exact current-main graph');
   if(nodehubTiersBilling.graphs[entry]?.[path]) assert.match(change.after,/^[0-9a-f]{64}$/,'Stripe billing overlay pins its exact intermediate source bytes before the NodeHub tiers and billing delta');
   else assertHistoricalCandidate(entry,path,change,'Stripe billing overlay pins the exact local source bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(owaspAudit.graphs[entry]??{})) {
   assert.ok(owaspAudit.allowedPaths.includes(path),'OWASP audit remediation stays within its four reviewed runtime files');
   assert.equal(expected[path]??null,change.before,'OWASP audit remediation starts from the exact tested PR head graph');
   assert.equal(change.after,billingOrdering.graphs[entry]?.[path]?.before??securityRemediation.graphs[entry]?.[path]?.before??nodehubTiersBilling.graphs[entry]?.[path]?.before??taskTimeframe.graphs[entry]?.[path]?.before??graphBeforeAuth(root,entry)[path],'OWASP audit remediation pins the source graph before the follow-up remediation');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(billingOrdering.graphs[entry]??{})) {
   assert.ok(billingOrdering.allowedPaths.includes(path),'webhook ordering and owner-approval remediation stays within its exact reviewed runtime');
   assert.equal(expected[path]??null,change.before,'follow-up remediation starts from the exact preserved OWASP audit source graph');
   assert.equal(change.after,securityRemediation.graphs[entry]?.[path]?.before??signedAutomation.graphs[entry]?.[path]?.before??nodehubTiersBilling.graphs[entry]?.[path]?.before??taskTimeframe.graphs[entry]?.[path]?.before??graphBeforeAuth(root,entry)[path],'follow-up remediation pins the exact source bytes before the 2025 security overlay');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(securityRemediation.graphs[entry]??{})) {
   assert.ok(securityRemediation.allowedPaths.includes(path),'OWASP 2025 security remediation stays within its reviewed runtime');
   assert.equal(expected[path]??null,change.before,'OWASP 2025 security remediation starts from the exact preserved PR 131 graph');
   assert.equal(change.after,signedAutomation.graphs[entry]?.[path]?.before??retrievalScreening.graphs[entry]?.[path]?.before??nodehubTiersBilling.graphs[entry]?.[path]?.before??taskTimeframe.graphs[entry]?.[path]?.before??graphBeforeAuth(root,entry)[path],'OWASP 2025 security remediation pins the source graph before the signed-automation follow-up');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(signedAutomation.graphs[entry]??{})) {
   assert.ok(signedAutomation.allowedPaths.includes(path),'signed automation replay stays within the HMAC decide and send runtime');
   assert.equal(expected[path]??null,change.before,'signed automation replay starts from the exact preserved 2025 security graph');
   assert.equal(change.after,nodehubTiersBilling.graphs[entry]?.[path]?.before??grokBroadcastCloseWarning.graphs[entry]?.[path]?.before??taskTimeframe.graphs[entry]?.[path]?.before??graphBeforeAuth(root,entry)[path],'signed automation replay pins the exact local source bytes before the tier billing overlay');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(retrievalScreening.graphs[entry]??{})) {
   assert.ok(retrievalScreening.allowedPaths.includes(path)||retrievalScreening.addedRuntimeFiles.includes(path),'retrieval screening changes stay within reviewed support decision files and declared new module');
   assert.equal(expected[path]??null,change.before,'retrieval screening starts from the exact merged main graph');
   if(!uloRejectedDraft.graphs[entry]?.[path]) assert.equal(change.after,nodehubTiersBilling.graphs[entry]?.[path]?.before??taskTimeframe.graphs[entry]?.[path]?.before??graphBeforeAuth(root,entry)[path],'retrieval screening pins the exact local source bytes before the tier billing overlay');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(uloRejectedDraft.graphs[entry]??{})) {
   assert.ok(uloRejectedDraft.allowedPaths.includes(path),'ULO rejected-draft guard stays within the reviewed runtime');
   assert.equal(expected[path]??null,change.before,'ULO rejected-draft guard starts from the exact merged main graph');
   assert.equal(change.after,nodehubTiersBilling.graphs[entry]?.[path]?.before??taskTimeframe.graphs[entry]?.[path]?.before??graphBeforeAuth(root,entry)[path],'ULO rejected-draft guard pins the exact local source bytes before the tier billing overlay');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(nodehubTiersBilling.graphs[entry]??{})) {
   assert.ok(nodehubTiersBilling.allowedPaths.includes(path),'NodeHub tiers and billing stay within their explicitly reviewed runtime');
   assert.equal(expected[path]??null,change.before,'NodeHub tiers and billing begin from the exact pinned current-main graph');
   assert.equal(change.after,nodehubLiveBillingActivation.graphs[entry]?.[path]?.before??nodehubLiveCheckoutReservationRelease.graphs[entry]?.[path]?.before??uloReplyPendingRecentMessages.graphs[entry]?.[path]?.before??taskTimeframe.graphs[entry]?.[path]?.before??graphBeforeAuth(root,entry)[path]??null,'NodeHub tiers and billing bind the exact source bytes before the live activation and checkout follow-ups');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(nodehubLiveBillingActivation.graphs[entry]??{})) {
   assert.ok(nodehubLiveBillingActivation.allowedPaths.includes(path),'live billing activation stays within its explicitly reviewed runtime');
   assert.equal(expected[path]??null,change.before,'live billing activation starts from verified merged main');
   assert.equal(change.after,nodehubLiveCheckoutReservationRelease.graphs[entry]?.[path]?.before??taskTimeframe.graphs[entry]?.[path]?.before??graphBeforeAuth(root,entry)[path]??null,'live billing activation binds the exact source bytes before the checkout follow-up');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(nodehubLiveCheckoutReservationRelease.graphs[entry]??{})) {
   assert.ok(nodehubLiveCheckoutReservationRelease.allowedPaths.includes(path),'checkout reservation retryability stays within its reviewed runtime');
   assert.equal(expected[path]??null,change.before,'checkout reservation retryability starts from the exact live activation graph');
   assert.equal(change.after,grokBroadcastCloseWarning.graphs[entry]?.[path]?.before??taskTimeframe.graphs[entry]?.[path]?.before??graphBeforeAuth(root,entry)[path]??null,'checkout reservation retryability binds the exact local source bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(grokBroadcastCloseWarning.graphs[entry]??{})) {
   assert.ok(grokBroadcastCloseWarning.allowedPaths.includes(path),'broadcast close warning stays within the reviewed broadcast runtime');
   assert.equal(expected[path]??null,change.before,'broadcast close warning starts from the pinned broadcast style graph');
   assert.equal(change.after,grokBroadcastMassSend.graphs[entry]?.[path]?.before??taskTimeframe.graphs[entry]?.[path]?.before??graphBeforeAuth(root,entry)[path]??null,'broadcast close warning binds the exact local source bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(grokBroadcastMassSend.graphs[entry]??{})) {
   assert.ok(grokBroadcastMassSend.allowedPaths.includes(path)||grokBroadcastMassSend.addedRuntimeFiles.includes(path),'broadcast mass send stays within the reviewed broadcast runtime');
   assert.equal(expected[path]??null,change.before,'broadcast mass send starts from the pinned close-warning graph');
   assert.equal(change.after,grokBroadcastReadCap.graphs[entry]?.[path]?.before??uloReplyPendingRecentMessages.graphs[entry]?.[path]?.before??earningsDailyAutomation.graphs[entry]?.[path]?.before??earningsDailyDayFilter.graphs[entry]?.[path]?.before??tasksAllocationRead.graphs[entry]?.[path]?.before??taskTimeframe.graphs[entry]?.[path]?.before??graphBeforeAuth(root,entry)[path]??null,'broadcast mass send binds the exact local source bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(grokBroadcastReadCap.graphs[entry]??{})) {
   assert.ok(grokBroadcastReadCap.allowedPaths.includes(path),'broadcast read cap stays within the reviewed provider reads');
   assert.equal(expected[path]??null,change.before,'broadcast read cap starts from the pinned mass-send graph');
   assert.equal(change.after,uloReplyPendingRecentMessages.graphs[entry]?.[path]?.before??earningsDailyAutomation.graphs[entry]?.[path]?.before??earningsDailyDayFilter.graphs[entry]?.[path]?.before??tasksAllocationRead.graphs[entry]?.[path]?.before??taskTimeframe.graphs[entry]?.[path]?.before??graphBeforeAuth(root,entry)[path]??null,'broadcast read cap binds the exact local source bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(uloReplyPendingRecentMessages.graphs[entry]??{})) {
   assert.ok(uloReplyPendingRecentMessages.allowedPaths.includes(path),'ulo reply pending recent messages stays within its reviewed runtime');
   assert.equal(expected[path]??null,change.before,'ulo reply pending recent messages starts from the pinned provider-read graph');
   assert.equal(change.after,earningsDailyAutomation.graphs[entry]?.[path]?.before??earningsDailyDayFilter.graphs[entry]?.[path]?.before??tasksAllocationRead.graphs[entry]?.[path]?.before??taskTimeframe.graphs[entry]?.[path]?.before??graphBeforeAuth(root,entry)[path]??null,'ulo reply pending recent messages binds the exact local source bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(earningsDailyAutomation.graphs[entry]??{})) {
   assert.ok(earningsDailyAutomation.allowedPaths.includes(path)||earningsDailyAutomation.addedRuntimeFiles.includes(path),'earnings daily automation stays within its reviewed runtime');
   assert.equal(expected[path]??null,change.before,'earnings daily automation starts from the pinned pending-recent-messages graph');
   assert.equal(change.after,earningsDailyDayFilter.graphs[entry]?.[path]?.before??tasksAllocationRead.graphs[entry]?.[path]?.before??taskTimeframe.graphs[entry]?.[path]?.before??graphBeforeAuth(root,entry)[path]??null,'earnings daily automation binds the exact local source bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(earningsDailyDayFilter.graphs[entry]??{})) {
   assert.ok(earningsDailyDayFilter.allowedPaths.includes(path)||earningsDailyDayFilter.addedRuntimeFiles.includes(path),'earnings daily day filter stays within its reviewed runtime');
   assert.equal(expected[path]??null,change.before,'earnings daily day filter starts from the pinned earnings-daily graph');
   assert.equal(change.after,tasksAllocationRead.graphs[entry]?.[path]?.before??taskTimeframe.graphs[entry]?.[path]?.before??graphBeforeAuth(root,entry)[path]??null,'earnings daily day filter binds the exact local source bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(tasksAllocationRead.graphs[entry]??{})) {
   assert.ok(tasksAllocationRead.allowedPaths.includes(path),'tasks allocation read stays within the allocation projection');
   assert.equal(expected[path]??null,change.before,'tasks allocation read starts from the pinned allocation graph');
   assert.equal(change.after,taskTimeframe.graphs[entry]?.[path]?.before??graphBeforeAuth(root,entry)[path]??null,'tasks allocation read binds the exact local source bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(taskTimeframe.graphs[entry]??{})) {
   assert.ok(taskTimeframe.allowedPaths.includes(path)||taskTimeframe.addedRuntimeFiles.includes(path),'task timeframe report stays within its reviewed runtime');
   assert.equal(expected[path]??null,change.before,'task timeframe report starts from the pinned allocation graph');
   assert.equal(change.after,taskStartup.graphs[entry]?.[path]?.before??graphBeforeAuth(root,entry)[path]??null,'task timeframe report binds the source bytes before startup performance');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(taskStartup.graphs[entry]??{})) {
   assert.ok(taskStartup.allowedPaths.includes(path),'startup performance stays within the read runtime');
   assert.equal(expected[path]??null,change.before,'startup performance binds the exact main baseline');
   assert.equal(change.after,graphBeforeAuth(root,entry)[path]??null,'startup performance binds the candidate bytes');
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(authIsolation.graphs[entry]??{})) {
   assert.ok(authIsolation.allowedPaths.includes(path),'authentication isolation stays within the request and storage boundaries');
   assert.equal(expected[path]??null,change.before,'authentication isolation starts from the verified main graph');
   assert.equal(change.after,graphBeforePass(root,entry)[path]??null,'authentication isolation binds the bytes before pass latency changes');
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(impeccableLayout.graphs[entry]??{})) {
   assert.ok(impeccableLayout.allowedPaths.includes(path),'UI preview changes only the shared widget sizing registry');
   assert.equal(expected[path]??null,change.before,'UI preview binds the existing registry bytes');
   assert.equal(graphBeforeExistingStock(root,entry)[path]??null,change.after,'UI preview pins the exact candidate registry bytes');
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(passLatency.graphs[entry]??{})) {
   assert.ok(passLatency.allowedPaths.includes(path),'pass latency changes only the request boundary and target reads');
   assert.equal(expected[path]??null,change.before,'pass latency starts from the exact main graph');
   assert.equal(change.after,issuancePointReads.graphs[entry]?.[path]?.before??claimJoin.graphs[entry]?.[path]?.before??graphBeforeExistingStock(root,entry)[path]??null,'pass latency pins the candidate runtime bytes');
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(issuancePointReads.graphs[entry]??{})) {
   assert.ok(issuancePointReads.allowedPaths.includes(path),'issuance point reads stay on the selected license and its pass runtime');
   assert.equal(expected[path]??null,change.before,'issuance point reads start from the pinned latency graph');
   assert.equal(change.after,claimJoin.graphs[entry]?.[path]?.before??graphBeforeExistingStock(root,entry)[path]??null,'issuance point reads pin the candidate runtime bytes');
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(claimJoin.graphs[entry]??{})) {
   assert.ok(claimJoin.allowedPaths.includes(path),'claim join stays on the pass runtime and its published inventory');
   assert.equal(expected[path]??null,change.before,'claim join starts from the pinned point-read graph');
   assert.equal(change.after,activationFence.graphs[entry]?.[path]?.before??readyPool.graphs[entry]?.[path]?.before??graphBeforeExistingStock(root,entry)[path]??null,'claim join pins the candidate runtime bytes');
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(activationFence.graphs[entry]??{})) {
   assert.ok(activationFence.allowedPaths.includes(path),'activation fence stays on the pass runtime and its storage reads');
   assert.equal(expected[path]??null,change.before,'activation fence starts from the pinned claim-join graph');
   assert.equal(change.after,readyPool.graphs[entry]?.[path]?.before??graphBeforeExistingStock(root,entry)[path]??null,'activation fence pins the candidate runtime bytes');
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(readyPool.graphs[entry]??{})) {
   assert.ok(readyPool.allowedPaths.includes(path),'ready lease pool stays on the pass runtime and its claim storage');
   assert.equal(expected[path]??null,change.before,'ready lease pool starts from the pinned activation-fence graph');
   assert.equal(graphBeforeExistingStock(root,entry)[path]??null,change.after,'ready lease pool pins the candidate runtime bytes');
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(existingStock.graphs[entry]??{})) {
   assert.ok(existingStock.allowedPaths.includes(path),'existing-code stock remains within its explicit runtime scope');
   assert.equal(expected[path]??null,change.before,'existing-code stock starts from exact main bytes');
   assert.equal(graphBeforeUnboundStock(root,entry)[path]??null,change.after,'existing-code stock pins exact candidate bytes');
   expected[path]=change.after;
  }
  for(const [path,change]of Object.entries(unboundStock.graphs[entry]??{})){
   assert.ok(unboundStock.allowedPaths.includes(path));
   assert.equal(expected[path]??null,change.before);
   assert.equal(graphBeforeGrokLease(root,entry)[path]??null,change.after);
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(grokLeaseExtend.graphs[entry]??{})) {
   assert.ok(grokLeaseExtend.allowedPaths.includes(path)||grokLeaseExtend.addedRuntimeFiles.includes(path),'grok lease extend stays within its signed automation runtime');
   assert.equal(expected[path]??null,change.before,'grok lease extend starts from the pinned main graph');
   assert.equal(change.after,graphBeforeBurst(root,entry)[path]??null,'grok lease extend binds the exact local source bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(readyPoolAutomation.graphs[entry]??{})) {
   assert.ok(readyPoolAutomation.allowedPaths.includes(path)||readyPoolAutomation.addedRuntimeFiles.includes(path),'ready pool automation stays within its signed runtime');
   assert.equal(expected[path]??null,change.before,'ready pool automation starts from the pinned grok lease extend graph');
   assert.equal(change.after,graphBeforeBurst(root,entry)[path]??null,'ready pool automation binds the exact local source bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(burstCapacity.graphs[entry]??{})) {
   assert.ok(burstCapacity.allowedPaths.includes(path),'burst capacity stays within the declared pass runtime');
   assert.equal(expected[path]??null,change.before,'burst capacity starts from reviewed main bytes');
   assert.equal(change.after,graphBeforeBulk(root,entry)[path]??null,'burst capacity binds exact candidate bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(bulkPrepared.graphs[entry]??{})) {
   assert.ok(bulkPrepared.allowedPaths.includes(path),'bulk preparation stays within its declared runtime scope');
   assert.equal(expected[path]??null,change.before,'bulk preparation starts from reviewed PR165');
   assert.equal(change.after,post166.graphs[entry]?.[path]?.before??graphBeforeStaleReport(root,entry)[path]??null,'bulk preparation binds exact candidate bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(post166.graphs[entry]??{})) {
   assert.ok(post166.allowedPaths.includes(path)||post166.addedRuntimeFiles.includes(path),'post-166 snapshot stays within its declared runtime scope');
   assert.equal(expected[path]??null,change.before,'post-166 snapshot starts from the reviewed graph');
   assert.equal(change.after,graphBeforeStaleReport(root,entry)[path]??null,'post-166 snapshot binds exact candidate bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(staleReport.graphs[entry]??{})) {
   assert.ok(staleReport.allowedPaths.includes(path)||staleReport.addedRuntimeFiles.includes(path),'stale report stays within its signed automation runtime');
   assert.equal(expected[path]??null,change.before,'stale report starts from the pinned source graph');
   assert.equal(change.after,graphBeforeStaleRevoke(root,entry)[path]??null,'stale report binds exact candidate bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(staleRevoke.graphs[entry]??{})) {
   assert.ok(staleRevoke.allowedPaths.includes(path)||staleRevoke.addedRuntimeFiles.includes(path),'stale revoke stays within its signed automation runtime');
   assert.equal(expected[path]??null,change.before,'stale revoke starts from the pinned source graph');
   assert.equal(change.after,graphBeforeBulkStaleReport(root,entry)[path]??null,'stale revoke binds exact candidate bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  const previewCandidate=beforeRouteSplit(root,entry);
  const candidate=revertGraph({...previewCandidate},previewDemo.graphs[entry]);
  const beforeProtocolForwarding=revertGraph({...candidate},protocolForwarding.graphs[entry]);
  const beforeGrokLicenseMetrics=revertGraph({...beforeProtocolForwarding},grokLicenseMetrics.graphs[entry]);
  const beforeUloReplyAuditCorrelation=revertGraph({...beforeGrokLicenseMetrics},uloReplyAuditCorrelation.graphs[entry]);
  const beforeAutomationReliability=revertGraph({...beforeUloReplyAuditCorrelation},automationReliability.graphs[entry]);
  const beforeWalletWriteChurn=revertGraph({...beforeAutomationReliability},walletWriteChurn.graphs[entry]);
  const beforeEarlyMatchWriteChurn=revertGraph({...beforeWalletWriteChurn},earlyMatchWriteChurn.graphs[entry]);
  const beforeWp1QueueHardening=revertGraph({...beforeEarlyMatchWriteChurn},wp1QueueHardening.graphs[entry]);
  const beforeUloReplyBroadcastNotAReply=revertGraph({...beforeWp1QueueHardening},uloReplyBroadcastNotAReply.graphs[entry]);
  const beforeGrokBroadcastConversationPaging=revertGraph({...beforeUloReplyBroadcastNotAReply},grokBroadcastConversationPaging.graphs[entry]);
  const beforeGrokBroadcastLineBreaks=revertGraph({...beforeGrokBroadcastConversationPaging},grokBroadcastLineBreaks.graphs[entry]);
  const beforeFixtureSupportRunLimits=revertGraph({...beforeGrokBroadcastLineBreaks},fixtureSupportRunLimits.graphs[entry]);
  const beforeReplyChecks=revertGraph({...beforeFixtureSupportRunLimits},replyChecks.graphs[entry]);
  const beforeLeaseReviewStepLimit=revertGraph({...beforeReplyChecks},leaseReviewStepLimit.graphs[entry]);
  const beforeLeaseRefKeyring=revertGraph({...beforeLeaseReviewStepLimit},leaseRefKeyring.graphs[entry]);
  const beforeAgentLeaseReview=revertGraph({...beforeLeaseRefKeyring},agentLeaseReview.graphs[entry]);
  const beforeQueuedReplyTarget=revertGraph({...beforeAgentLeaseReview},queuedReplyTarget.graphs[entry]);
  const beforeDraftsGateway=revertGraph({...beforeQueuedReplyTarget},draftsGateway.graphs[entry]);
  const live=revertGraph({...beforeDraftsGateway},nodehubAgent.graphs[entry]);
  const beforeDemoBilling=revertGraph({...live},demoBilling.graphs[entry]);
  const current=revertGraph({...beforeDemoBilling},grokHmacOverlap.graphs[entry]);
  for(const [path,change] of Object.entries(bulkStaleReport.graphs[entry]??{})) {
   assert.ok(bulkStaleReport.allowedPaths.includes(path)||bulkStaleReport.addedRuntimeFiles.includes(path),'bulk stale report stays within its signed audit runtime');
   assert.equal(expected[path]??null,change.before,'bulk stale report starts from the pinned source graph');
   assert.equal(change.after,widgetOverlap.graphs[entry]?.[path]?.before??originProxy.graphs[entry]?.[path]?.before??guideUploadLimit.graphs[entry]?.[path]?.before??storageRekey.graphs[entry]?.[path]?.before??current[path]??null,'bulk stale report binds exact candidate bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(widgetOverlap.graphs[entry]??{})) {
   assert.ok(widgetOverlap.allowedPaths.includes(path),'widget overlap stays within the credential runtime');
   assert.equal(expected[path]??null,change.before,'widget overlap starts from the pinned source graph');
   assert.equal(storageRekey.graphs[entry]?.[path]?.before??current[path]??null,change.after,'widget overlap binds exact candidate bytes');
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(originProxy.graphs[entry]??{})) {
   assert.ok(originProxy.allowedPaths.includes(path),'origin proxy stays within the Worker runtime boundary');
   assert.equal(expected[path]??null,change.before,'origin proxy starts from the pinned source graph');
   assert.equal(storageRekey.graphs[entry]?.[path]?.before??current[path]??null,change.after,'origin proxy binds exact candidate bytes');
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(guideUploadLimit.graphs[entry]??{})) {
   assert.ok(guideUploadLimit.allowedPaths.includes(path),'guide upload limit stays within the reviewed files');
   assert.equal(expected[path]??null,change.before,'guide upload limit starts from the pinned source graph');
   assert.equal(storageRekey.graphs[entry]?.[path]?.before??current[path]??null,change.after,'guide upload limit binds exact candidate bytes');
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(storageRekey.graphs[entry]??{})) {
   assert.ok(storageRekey.allowedPaths.includes(path)||storageRekey.addedRuntimeFiles.includes(path),'storage re-key stays within the reviewed storage runtime');
   assert.equal(expected[path]??null,change.before,'storage re-key starts from the pinned source graph');
   assert.equal(vercelFunctions.graphs[entry]?.[path]?.before??current[path]??null,change.after,'storage re-key binds exact candidate bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(vercelFunctions.graphs[entry]??{})) {
   assert.ok(vercelFunctions.allowedPaths.includes(path),'vercel functions deployment stays within the production config');
   assert.equal(expected[path]??null,change.before,'vercel functions deployment starts from the pinned source graph');
   assert.equal(current[path]??null,change.after,'vercel functions deployment binds exact candidate bytes');
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(grokHmacOverlap.graphs[entry]??{})) {
   assert.ok(grokHmacOverlap.allowedPaths.includes(path),'grok HMAC overlap stays within the signature verifier');
   assert.equal(expected[path]??null,change.before,'grok HMAC overlap starts from the pinned source graph');
   assert.equal(beforeDemoBilling[path]??null,change.after,'grok HMAC overlap binds exact candidate bytes');
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(demoBilling.graphs[entry]??{})) {
   assert.ok(demoBilling.allowedPaths.includes(path),'demo billing reads stay within the BFF');
   assert.equal(expected[path]??null,change.before,'demo billing reads start from the pinned source graph');
   assert.equal(live[path]??null,change.after,'demo billing reads bind exact candidate bytes');
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(nodehubAgent.graphs[entry]??{})) {
   assert.ok(nodehubAgent.allowedPaths.includes(path)||nodehubAgent.addedRuntimeFiles.includes(path),'the agent stays within its own runtime and the named integration points');
   assert.equal(expected[path]??null,change.before,'the agent starts from the pinned source graph');
   assert.equal(beforeDraftsGateway[path]??null,change.after,'the agent binds exact candidate bytes');
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(draftsGateway.graphs[entry]??{})) {
   assert.ok(draftsGateway.allowedPaths.includes(path)||draftsGateway.addedRuntimeFiles.includes(path),'gateway drafting stays within the drafting runtime');
   assert.equal(expected[path]??null,change.before,'gateway drafting starts from the pinned source graph');
   assert.equal(beforeQueuedReplyTarget[path]??null,change.after,'gateway drafting binds exact candidate bytes');
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(queuedReplyTarget.graphs[entry]??{})) {
   assert.ok(queuedReplyTarget.allowedPaths.includes(path),'the queued reply binding stays within the reply automation');
   assert.equal(expected[path]??null,change.before,'the queued reply binding starts from the pinned source graph');
   assert.equal(beforeAgentLeaseReview[path]??null,change.after,'the queued reply binding binds exact candidate bytes');
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(agentLeaseReview.graphs[entry]??{})) {
   assert.ok(agentLeaseReview.allowedPaths.includes(path)||agentLeaseReview.addedRuntimeFiles.includes(path),'the lease review stays within its own runtime and the named integration points');
   assert.equal(expected[path]??null,change.before,'the lease review starts from the pinned source graph');
   assert.equal(beforeLeaseRefKeyring[path]??null,change.after,'the lease review binds exact candidate bytes');
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(leaseRefKeyring.graphs[entry]??{})) {
   assert.ok(leaseRefKeyring.allowedPaths.includes(path),'the lease reference key stays within the lease store and its wiring');
   assert.equal(expected[path]??null,change.before,'the lease reference key starts from the pinned source graph');
   assert.equal(beforeLeaseReviewStepLimit[path]??null,change.after,'the lease reference key binds exact candidate bytes');
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(leaseReviewStepLimit.graphs[entry]??{})) {
   assert.ok(leaseReviewStepLimit.allowedPaths.includes(path),'the step limit stays within the lease review and its startup');
   assert.equal(expected[path]??null,change.before,'the step limit starts from the pinned source graph');
   assert.equal(beforeReplyChecks[path]??null,change.after,'the step limit binds exact candidate bytes');
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(replyChecks.graphs[entry]??{})) {
   assert.ok(replyChecks.allowedPaths.includes(path),'the reply checks stay within the drafting checks');
   assert.equal(expected[path]??null,change.before,'the reply checks start from the pinned source graph');
   assert.equal(beforeFixtureSupportRunLimits[path]??null,change.after,'the reply checks bind exact candidate bytes');
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(fixtureSupportRunLimits.graphs[entry]??{})) {
   assert.ok(fixtureSupportRunLimits.allowedPaths.includes(path),'the fixture run limits stay within the BFF');
   assert.equal(expected[path]??null,change.before,'the fixture run limits start from the pinned source graph');
   assert.equal(beforeGrokBroadcastLineBreaks[path]??null,change.after,'the fixture run limits bind exact candidate bytes');
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(grokBroadcastLineBreaks.graphs[entry]??{})) {
   assert.ok(grokBroadcastLineBreaks.allowedPaths.includes(path),'the broadcast line breaks stay within the broadcast style and mass send');
   assert.equal(expected[path]??null,change.before,'the broadcast line breaks start from the pinned source graph');
   assert.equal(beforeGrokBroadcastConversationPaging[path]??null,change.after,'the broadcast line breaks bind exact candidate bytes');
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(grokBroadcastConversationPaging.graphs[entry]??{})) {
   assert.ok(grokBroadcastConversationPaging.allowedPaths.includes(path),'the conversation paging stays within mass send');
   assert.equal(expected[path]??null,change.before,'the conversation paging starts from the pinned source graph');
   assert.equal(beforeUloReplyBroadcastNotAReply[path]??null,change.after,'the conversation paging binds exact candidate bytes');
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(uloReplyBroadcastNotAReply.graphs[entry]??{})) {
   assert.ok(uloReplyBroadcastNotAReply.allowedPaths.includes(path),'the broadcast-is-not-a-reply fix stays within ULO reply and its routes');
   assert.equal(expected[path]??null,change.before,'the broadcast-is-not-a-reply fix starts from the pinned source graph');
   assert.equal(beforeWp1QueueHardening[path]??null,change.after,'the broadcast-is-not-a-reply fix binds exact candidate bytes');
   expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(wp1QueueHardening.graphs[entry]??{})) {
   assert.ok(wp1QueueHardening.allowedPaths.includes(path),'queue hardening stays within its reviewed runtime');
   assert.equal(expected[path]??null,change.before,'queue hardening starts from the pinned source graph');
   assert.equal(beforeEarlyMatchWriteChurn[path]??null,change.after,'queue hardening binds exact candidate bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(earlyMatchWriteChurn.graphs[entry]??{})) {
   assert.ok(earlyMatchWriteChurn.allowedPaths.includes(path),'the early-match write churn fix stays within the inventory snapshot');
   assert.equal(expected[path]??null,change.before,'the early-match write churn fix starts from the pinned source graph');
   assert.equal(beforeWalletWriteChurn[path]??null,change.after,'the early-match write churn fix binds exact candidate bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(walletWriteChurn.graphs[entry]??{})) {
   assert.ok(walletWriteChurn.allowedPaths.includes(path),'the wallet write churn fix stays within the License Pass store');
   assert.equal(expected[path]??null,change.before,'the wallet write churn fix starts from the pinned source graph');
   assert.equal(beforeAutomationReliability[path]??null,change.after,'the wallet write churn fix binds exact candidate bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(automationReliability.graphs[entry]??{})) {
   assert.ok(automationReliability.allowedPaths.includes(path),'the automation reliability fixes stay within the cron, License Pass and ULO reply');
   assert.equal(expected[path]??null,change.before,'the automation reliability fixes start from the pinned source graph');
   assert.equal(beforeUloReplyAuditCorrelation[path]??null,change.after,'the automation reliability fixes bind exact candidate bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(uloReplyAuditCorrelation.graphs[entry]??{})) {
   assert.ok(uloReplyAuditCorrelation.allowedPaths.includes(path),'the audit correlation ID stays within the audit log and ULO reply automation');
   assert.equal(expected[path]??null,change.before,'the audit correlation ID starts from the pinned source graph');
   assert.equal(beforeGrokLicenseMetrics[path]??null,change.after,'the audit correlation ID binds exact candidate bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(grokLicenseMetrics.graphs[entry]??{})) {
   assert.ok(grokLicenseMetrics.allowedPaths.includes(path),'the license metrics route stays within the BFF, its module and the route registry');
   assert.equal(expected[path]??null,change.before,'the license metrics route starts from the pinned source graph');
   assert.equal(beforeProtocolForwarding[path]??null,change.after,'the license metrics route binds the bytes before the protocol-forwarding inventory');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  for(const [path,change] of Object.entries(protocolForwarding.graphs[entry]??{})) {
   assert.ok(protocolForwarding.allowedPaths.includes(path),'the protocol-forwarding inventory stays within the source route table');
   assert.equal(expected[path]??null,change.before,'the protocol-forwarding inventory starts from the pinned license metrics graph');
   assert.equal(candidate[path]??null,change.after,'the protocol-forwarding inventory binds exact candidate bytes');
   if(change.after===null)delete expected[path];else expected[path]=change.after;
  }
  assert.deepEqual(candidate,expected);
  for(const [path,change] of Object.entries(previewDemo.graphs[entry]??{})) {
   assert.ok(previewDemo.allowedPaths.includes(path));
   assert.equal(expected[path],change.before);
   assert.equal(previewCandidate[path],change.after);
   expected[path]=change.after;
  }
  assert.deepEqual(previewCandidate,expected);
 });
}
