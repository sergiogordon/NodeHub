import { lintCommunityDraft } from "./community-ai.mjs";
import { communityJson } from "./community-api-auth.mjs";
import {
  ADAPTED_APPROVAL_REQUIRED_CODE,
  ADAPTED_DISPATCH_APPROVAL_IMPLEMENTED,
  communityDispatchGate,
} from "./community-guards.mjs";
import { resolveTenantRecipients } from "./community-send.mjs";
import {
  createCampaign,
  getAutonomySettings,
  getCampaign,
  getDraft,
  getLatestBrief,
  transitionDraft,
  updateCampaignState,
  upsertCampaignRecipients,
} from "./community-store.mjs";

const DECISIONS = new Set(["approve", "edit", "reject"]);
const MAX_CAMPAIGN_RECIPIENTS = 2000;

function lintOptionsFor(draft, brief) {
  const ctx = draft.context || {};
  const triage = ctx.triage || {};
  return {
    kind: draft.kind,
    inboundText: draft.inboundPreview || "",
    isUptimeQuestion: Boolean(triage.isUptimeQuestion ?? ctx.isUptimeQuestion),
    isWithdrawal: Boolean(triage.isWithdrawal ?? ctx.isWithdrawal),
    briefPublishedAt: brief?.publishedAt ?? null,
  };
}

/**
 * Shared approve / edit / reject handler for the operator UI route and the
 * GrokBot automation route.
 *
 * - The draft must still be `pending` (409 otherwise).
 * - The FINAL body (approve and edit) always goes through voice/lint checks.
 *   Only the operator UI may override lint flags; GrokBot never can.
 * - The decision is delivered to the workflow hook as `{ action, decision, ... }`.
 *   The route never marks a draft approved: the workflow does that when it sends.
 *   If the hook cannot be resumed, approve/edit fail with 409 and nothing changes;
 *   reject falls back to a guarded pending -> rejected write (no workflow to send).
 */
export async function handleDraftDecision({
  tenantId,
  db,
  draftId,
  payload,
  source,
  allowLintOverride = false,
  resumeHook,
  env = process.env,
  now = Date.now,
}) {
  if (!tenantId) return communityJson({ error: { code: "TENANT_REQUIRED" } }, 403);
  const action = typeof payload?.decision === "string" ? payload.decision.trim() : "";
  if (!draftId || !DECISIONS.has(action)) {
    return communityJson({ error: { code: "INVALID_DECISION" } }, 400);
  }

  const draft = await getDraft(db, tenantId, draftId);
  if (!draft) return communityJson({ error: { code: "DRAFT_NOT_FOUND" } }, 404);
  if (draft.state !== "pending") {
    return communityJson({ error: { code: "DRAFT_NOT_PENDING", state: draft.state } }, 409);
  }

  let editedBody = null;
  if (action !== "reject") {
    const gate = communityDispatchGate(env, { tenantId });
    if (!gate.ok) return communityJson({ error: { code: gate.code } }, 503);
    if (action === "edit") {
      editedBody = typeof payload?.body === "string" ? payload.body.trim() : "";
      if (!editedBody) return communityJson({ error: { code: "DRAFT_BODY_REQUIRED" } }, 400);
    }
    const finalBody = editedBody ?? draft.body;
    const brief = await getLatestBrief(db, tenantId);
    const lint = lintCommunityDraft(finalBody, lintOptionsFor(draft, brief));
    const overridden = allowLintOverride && payload?.allowFlags === true;
    if (!lint.ok && !overridden) {
      return communityJson({ error: { code: "DRAFT_LINT_FAILED", flags: lint.flags }, lint }, 422);
    }
  }

  const decidedAt = now();
  const decisionSource = source;
  let hookResumed = false;
  try {
    await resumeHook(`cm-draft:${draftId}`, {
      action,
      decision: action,
      ...(editedBody !== null ? { body: editedBody } : {}),
      decisionSource,
      decidedAt,
    });
    hookResumed = true;
  } catch {
    // Hook missing/consumed: handled below via `hookResumed === false`.
  }

  if (!hookResumed) {
    if (action !== "reject") {
      return communityJson({ error: { code: "WORKFLOW_NOT_RESUMABLE" } }, 409);
    }
    const rejected = await transitionDraft(db, tenantId, draftId, ["pending"], {
      state: "rejected",
      decisionSource,
      decidedAt,
    });
    if (!rejected) {
      return communityJson({ error: { code: "DRAFT_NOT_PENDING" } }, 409);
    }
  }

  const updated = await getDraft(db, tenantId, draftId);
  return communityJson({ ok: true, draft: updated, hookResumed, decision: action });
}

/**
 * Create a campaign. It is ALWAYS created as `draft`; nothing is sent until an
 * operator confirms. `broadcastsMode`:
 *   - "review":  creating never starts a run; the operator reviews the saved
 *                campaign and starts it with a second, explicit `start` request.
 *   - "confirm": one request may create and start, but only with `confirm: true`.
 * Autopilot is not a valid broadcast mode.
 */
export async function handleCampaignCreate({
  tenantId,
  db,
  payload,
  startCampaign,
  env = process.env,
  resolveRecipients = resolveTenantRecipients,
}) {
  if (!tenantId) return communityJson({ error: { code: "TENANT_REQUIRED" } }, 403);
  const title = typeof payload?.title === "string" ? payload.title.trim() : "";
  const templateBody = typeof payload?.templateBody === "string" ? payload.templateBody.trim() : "";
  const copyMode = payload?.copyMode === "ai_adapted" ? "ai_adapted" : "reusable";
  if (!title || !templateBody) {
    return communityJson({ error: { code: "CAMPAIGN_FIELDS_REQUIRED" } }, 400);
  }
  if (copyMode === "ai_adapted" && !ADAPTED_DISPATCH_APPROVAL_IMPLEMENTED) {
    return communityJson({ error: { code: ADAPTED_APPROVAL_REQUIRED_CODE } }, 409);
  }
  const seen = new Set();
  const requestedLeaseIds = [];
  const recipients = [];
  for (const r of Array.isArray(payload?.recipients) ? payload.recipients : []) {
    const leaseId = typeof r?.leaseId === "string" ? r.leaseId.trim() : "";
    if (!leaseId || seen.has(leaseId)) continue;
    seen.add(leaseId);
    requestedLeaseIds.push(leaseId);
  }
  if (requestedLeaseIds.length > MAX_CAMPAIGN_RECIPIENTS) {
    return communityJson({ error: { code: "CAMPAIGN_TOO_MANY_RECIPIENTS" } }, 400);
  }

  // Client-supplied lease ids are never trusted: keep only leases the tenant's own
  // session lists as messageable. Client-supplied bodies/aliases are discarded, so
  // a caller cannot inject unreviewed copy; adapted copy is generated and linted
  // server-side by the workflow.
  let ignoredLeaseIds = [];
  if (requestedLeaseIds.length > 0) {
    let resolved;
    try {
      resolved = await resolveRecipients({ tenantId, leaseIds: requestedLeaseIds, env });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 503;
      return communityJson({ error: { code: error?.code ?? "CAMPAIGN_RECIPIENTS_UNAVAILABLE" } }, status);
    }
    ignoredLeaseIds = resolved.rejected;
    for (const row of resolved.allowed) {
      recipients.push({ leaseId: row.leaseId, licenseAlias: row.alias ?? null });
    }
    if (recipients.length === 0) {
      return communityJson(
        { error: { code: "CAMPAIGN_NO_ELIGIBLE_RECIPIENTS" }, ignoredCount: ignoredLeaseIds.length },
        422,
      );
    }
  }

  const settings = await getAutonomySettings(db, tenantId);
  const created = await createCampaign(db, {
    tenantId,
    title,
    segment: payload?.segment && typeof payload.segment === "object" ? payload.segment : {},
    copyMode,
    templateBody,
    state: "draft",
    totalCount: recipients.length,
  });
  if (recipients.length > 0) {
    await upsertCampaignRecipients(db, created.campaignId, tenantId, recipients);
  }

  const wantsStart = settings.broadcastsMode === "confirm" && payload?.confirm === true;
  if (!wantsStart) {
    return communityJson(
      {
        campaign: created,
        started: false,
        requiresConfirmation: true,
        broadcastsMode: settings.broadcastsMode,
        ignoredCount: ignoredLeaseIds.length,
      },
      201,
    );
  }
  const gate = communityDispatchGate(env, { tenantId });
  if (!gate.ok) {
    return communityJson({ campaign: created, started: false, error: { code: gate.code } }, 503);
  }
  const run = await launchCampaign({ db, tenantId, campaignId: created.campaignId, startCampaign });
  return communityJson({ campaign: run.campaign, runId: run.runId, started: true, ignoredCount: ignoredLeaseIds.length }, 201);
}

async function launchCampaign({ db, tenantId, campaignId, startCampaign }) {
  await updateCampaignState(db, tenantId, campaignId, { state: "running" });
  try {
    const runId = await startCampaign(tenantId, campaignId);
    const campaign = await updateCampaignState(db, tenantId, campaignId, { workflowRunId: runId });
    return { campaign, runId };
  } catch (error) {
    await updateCampaignState(db, tenantId, campaignId, { state: "failed" });
    throw error;
  }
}

/**
 * Campaign control: `start` (confirm a draft), `pause`, `resume`. Transitions are
 * validated against the current state; unknown/illegal moves are 409.
 */
export async function handleCampaignControl({
  tenantId,
  db,
  campaignId,
  payload,
  resumeHook,
  startCampaign,
  env = process.env,
}) {
  if (!tenantId) return communityJson({ error: { code: "TENANT_REQUIRED" } }, 403);
  const action = typeof payload?.action === "string" ? payload.action.trim() : "";
  if (!["start", "pause", "resume"].includes(action)) {
    return communityJson({ error: { code: "INVALID_CAMPAIGN_ACTION" } }, 400);
  }
  const existing = await getCampaign(db, tenantId, campaignId);
  if (!existing) return communityJson({ error: { code: "CAMPAIGN_NOT_FOUND" } }, 404);

  const illegal = () =>
    communityJson({ error: { code: "CAMPAIGN_STATE_INVALID", state: existing.state } }, 409);

  if (action === "pause") {
    if (existing.state !== "running" && existing.state !== "paused_reconnect") return illegal();
    const campaign = await updateCampaignState(db, tenantId, campaignId, { state: "paused" });
    return communityJson({ campaign, hookResumed: false });
  }

  // start / resume can cause sends: honor the gates and require explicit confirmation.
  const gate = communityDispatchGate(env, { tenantId });
  if (!gate.ok) return communityJson({ error: { code: gate.code } }, 503);
  if (existing.copyMode === "ai_adapted" && !ADAPTED_DISPATCH_APPROVAL_IMPLEMENTED) {
    return communityJson({ error: { code: ADAPTED_APPROVAL_REQUIRED_CODE } }, 409);
  }
  if (action === "start") {
    if (existing.state !== "draft") return illegal();
    if (payload?.confirm !== true) {
      return communityJson({ error: { code: "CAMPAIGN_CONFIRMATION_REQUIRED" } }, 400);
    }
    const run = await launchCampaign({ db, tenantId, campaignId, startCampaign });
    return communityJson({ campaign: run.campaign, runId: run.runId, started: true });
  }

  // resume
  if (existing.state !== "paused" && existing.state !== "paused_reconnect") return illegal();
  await updateCampaignState(db, tenantId, campaignId, { state: "running" });
  let hookResumed = false;
  try {
    await resumeHook(`cm-campaign-resume:${campaignId}`, { action: "resume", resumedAt: Date.now() });
    hookResumed = true;
  } catch {
    // Hook missing/consumed: handled below via `hookResumed === false`.
  }
  if (!hookResumed) {
    // No workflow is waiting: start a fresh run. It only sends recipients that are
    // still `pending`; claimed/sent ones are skipped by the atomic claim.
    const run = await launchCampaign({ db, tenantId, campaignId, startCampaign });
    return communityJson({ campaign: run.campaign, runId: run.runId, hookResumed: false, restarted: true });
  }
  const campaign = await getCampaign(db, tenantId, campaignId);
  return communityJson({ campaign, hookResumed: true });
}
