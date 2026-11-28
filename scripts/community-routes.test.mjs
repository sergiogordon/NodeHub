import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { GROK_SIGNATURE_HEADER, GROK_TIMESTAMP_HEADER, signGrokBotRequest } from "../server/ulo-reply-hmac.mjs";
import { adaptedCopyFlags } from "../server/vercel/community-ai.mjs";
import { requireGrokBotAutomation } from "../server/vercel/community-api-auth.mjs";
import { deliverApprovedDraft } from "../server/vercel/community-deliver.mjs";
import {
  assertSafeWebhookTarget,
  communityKillSwitchActive,
  isBlockedIp,
  normalizeDraftDecision,
  validateWebhookUrl,
} from "../server/vercel/community-guards.mjs";
import {
  handleCampaignControl,
  handleCampaignCreate,
  handleDraftDecision,
} from "../server/vercel/community-handlers.mjs";
import { communityDispatchGate, confirmBroadcastDelivery, resolveTenantRecipients, sendBroadcastChunk, sendCommunityOneToOne } from "../server/vercel/community-send.mjs";
import {
  claimCampaignRecipients,
  createDraft,
  getCampaign,
  getDraft,
  listCampaignRecipients,
  updateCampaignState,
  updateCampaignRecipient,
  upsertAutonomySettings,
  upsertCampaignRecipients,
  upsertWebhookConfig,
} from "../server/vercel/community-store.mjs";
import { dispatchCommunityWebhook } from "../server/vercel/community-webhook.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const T1 = "acct_1111111111111111111111111111aaaa";
const T2 = "acct_2222222222222222222222222222bbbb";
const LIVE = { UNETWORK_LIVE_MESSAGING: "1", UNETWORK_LIVE_MUTATIONS: "1" };
const allowAll = async ({ leaseIds }) => ({ allowed: leaseIds.map((leaseId) => ({ leaseId, alias: null })), rejected: [] });
const CLEAN_BODY = "Hey there, we've checked on your node and it's online now. You're all set on our end. Hang in there!";
const DASHY_BODY = "Hey there, your node is fine — we checked it. You're all set on our end. Hang in there!";

function createDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(path.resolve(__dirname, "../migrations/0068_community_workflows.sql"), "utf8"));
  sqlite.exec(readFileSync(path.resolve(__dirname, "../migrations/0069_community_phase5.sql"), "utf8"));
  return {
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      return {
        bind(...params) {
          const bound = params.map((p) => (p === undefined ? null : p));
          return {
            async run() {
              return { success: true, meta: { changes: stmt.run(...bound).changes } };
            },
            async first() {
              return stmt.get(...bound) ?? null;
            },
            async all() {
              return { results: stmt.all(...bound) };
            },
          };
        },
      };
    },
    close() {
      sqlite.close();
    },
  };
}

async function pendingDraft(db, overrides = {}) {
  const draftId = overrides.draftId ?? `draft_${Math.random().toString(16).slice(2)}`;
  await createDraft(db, {
    draftId,
    tenantId: T1,
    hookToken: `cm-draft:${draftId}`,
    kind: "inbound_reply",
    licenseId: "0xlicense",
    body: CLEAN_BODY,
    state: "pending",
    ...overrides,
  });
  return draftId;
}

const json = async (res) => ({ status: res.status, body: await res.json() });

/* ── (1) decision vs decision.action ────────────────────────────── */

test("normalizeDraftDecision accepts `action` or `decision` and rejects unknown values", () => {
  assert.equal(normalizeDraftDecision({ decision: "reject" }).action, "reject");
  assert.equal(normalizeDraftDecision({ action: "approve" }).action, "approve");
  assert.equal(normalizeDraftDecision({ action: "edit", body: "x" }).body, "x");
  assert.equal(normalizeDraftDecision({}), null);
  assert.equal(normalizeDraftDecision({ decision: "send_now" }), null);
  assert.equal(normalizeDraftDecision(null), null);
});

test("reject resumes the hook with action=reject and never approves or sends", async () => {
  const db = createDb();
  try {
    const draftId = await pendingDraft(db);
    const hooks = [];
    const res = await handleDraftDecision({ env: LIVE,
      tenantId: T1, db, draftId, payload: { decision: "reject" }, source: "operator_ui",
      resumeHook: async (token, payload) => hooks.push({ token, payload }),
    });
    assert.equal(res.status, 200);
    assert.equal(hooks.length, 1);
    assert.equal(hooks[0].token, `cm-draft:${draftId}`);
    assert.equal(hooks[0].payload.action, "reject");
    assert.equal(normalizeDraftDecision(hooks[0].payload).action, "reject");
    assert.equal((await getDraft(db, T1, draftId)).state, "pending"); // workflow, not the route, decides
  } finally {
    db.close();
  }
});

/* ── (2)(3) pending guard and failed resume ─────────────────────── */

test("decide routes only act on pending drafts", async () => {
  const db = createDb();
  try {
    for (const state of ["sent", "approved", "rejected", "failed", "superseded"]) {
      const draftId = await pendingDraft(db, { state });
      const res = await json(await handleDraftDecision({ env: LIVE,
        tenantId: T1, db, draftId, payload: { decision: "approve" }, source: "operator_ui",
        resumeHook: async () => assert.fail("hook must not be resumed"),
      }));
      assert.equal(res.status, 409, state);
      assert.equal(res.body.error.code, "DRAFT_NOT_PENDING");
    }
  } finally {
    db.close();
  }
});

test("failed hook resume does not mark an approved/edited draft approved", async () => {
  const db = createDb();
  try {
    const draftId = await pendingDraft(db);
    for (const payload of [{ decision: "approve" }, { decision: "edit", body: CLEAN_BODY }]) {
      const res = await json(await handleDraftDecision({ env: LIVE,
        tenantId: T1, db, draftId, payload, source: "operator_ui",
        resumeHook: async () => { throw new Error("hook not found"); },
      }));
      assert.equal(res.status, 409);
      assert.equal(res.body.error.code, "WORKFLOW_NOT_RESUMABLE");
      assert.equal((await getDraft(db, T1, draftId)).state, "pending");
    }
    // With no workflow alive a reject is safe and is recorded.
    const rej = await handleDraftDecision({ env: LIVE,
      tenantId: T1, db, draftId, payload: { decision: "reject" }, source: "operator_ui",
      resumeHook: async () => { throw new Error("hook not found"); },
    });
    assert.equal(rej.status, 200);
    assert.equal((await getDraft(db, T1, draftId)).state, "rejected");
  } finally {
    db.close();
  }
});

/* ── (4) kill switches ──────────────────────────────────────────── */

test("kill switch blocks approvals, deliveries, sends and broadcast chunks", async () => {
  const env = { NODEHUB_COMMUNITY_KILL_SWITCH: "1" };
  assert.equal(communityKillSwitchActive(env), true);
  assert.equal(communityKillSwitchActive({ NODEHUB_GROK_BROADCAST_KILL_SWITCH: "1" }), true);
  assert.equal(communityKillSwitchActive({}), false);

  const db = createDb();
  try {
    const draftId = await pendingDraft(db);
    const res = await json(await handleDraftDecision({
      tenantId: T1, db, draftId, payload: { decision: "approve" }, source: "operator_ui", env,
      resumeHook: async () => assert.fail("must not resume"),
    }));
    assert.equal(res.status, 503);

    let sends = 0;
    const out = await deliverApprovedDraft({
      db, tenantId: T1, draftId, finalBody: CLEAN_BODY, targetState: "approved",
      decisionSource: "test", env, send: async () => { sends += 1; return { ok: true }; },
    });
    assert.equal(out.status, "kill_switch");
    assert.equal(sends, 0);
    assert.equal((await getDraft(db, T1, draftId)).state, "failed");

    assert.equal((await sendCommunityOneToOne({ tenantId: T1, licenseId: "x", body: CLEAN_BODY, env, runtime: {} })).state, "kill_switch");
    assert.equal((await sendBroadcastChunk({ tenantId: T1, leaseIds: ["l1"], body: CLEAN_BODY, env, runtime: {} })).killSwitch, true);
  } finally {
    db.close();
  }
});

/* ── (5) campaigns respect broadcastsMode ───────────────────────── */

test("campaign create never starts in review mode and needs confirm in confirm mode", async () => {
  const db = createDb();
  try {
    const started = [];
    const startCampaign = async (tenantId, campaignId) => { started.push(campaignId); return "run_1"; };
    const payload = { title: "T", templateBody: CLEAN_BODY, recipients: [{ leaseId: "l1" }, { leaseId: "l1" }, { leaseId: "l2" }] };

    // default mode = review: even confirm:true does not start
    let res = await json(await handleCampaignCreate({ tenantId: T1, db, payload: { ...payload, confirm: true }, startCampaign, env: LIVE, resolveRecipients: allowAll }));
    assert.equal(res.status, 201);
    assert.equal(res.body.started, false);
    assert.equal(res.body.campaign.state, "draft");
    assert.equal(res.body.campaign.totalCount, 2);
    assert.equal(started.length, 0);
    const reviewCampaignId = res.body.campaign.campaignId;

    // review-mode campaign starts only via explicit control `start` + confirm
    const ctl = (body, extra = {}) => handleCampaignControl({ tenantId: T1, db, campaignId: reviewCampaignId, payload: body, resumeHook: async () => {}, startCampaign, env: LIVE, ...extra });
    assert.equal((await ctl({ action: "start" })).status, 400);
    assert.equal(started.length, 0);
    assert.equal((await ctl({ action: "start", confirm: true }, { env: { ...LIVE, NODEHUB_COMMUNITY_KILL_SWITCH: "1" } })).status, 503);
    assert.equal(started.length, 0);
    assert.equal((await ctl({ action: "start", confirm: true })).status, 200);
    assert.equal(started.length, 1);
    assert.equal((await getCampaign(db, T1, reviewCampaignId)).state, "running");
    assert.equal((await ctl({ action: "start", confirm: true })).status, 409); // not a draft anymore

    // confirm mode: needs confirm:true
    await upsertAutonomySettings(db, T1, { broadcastsMode: "confirm" });
    res = await json(await handleCampaignCreate({ tenantId: T1, db, payload, startCampaign, env: LIVE, resolveRecipients: allowAll }));
    assert.equal(res.body.started, false);
    res = await json(await handleCampaignCreate({ tenantId: T1, db, payload: { ...payload, confirm: true }, startCampaign, env: LIVE, resolveRecipients: allowAll }));
    assert.equal(res.body.started, true);
    assert.equal(started.length, 2);
  } finally {
    db.close();
  }
});

test("campaign pause/resume transitions are validated and tenant scoped", async () => {
  const db = createDb();
  try {
    const startCampaign = async () => "run_x";
    const created = await json(await handleCampaignCreate({ tenantId: T1, db, payload: { title: "T", templateBody: CLEAN_BODY, recipients: [{ leaseId: "l1" }] }, startCampaign, env: LIVE, resolveRecipients: allowAll }));
    const campaignId = created.body.campaign.campaignId;
    const call = (tenantId, action) => handleCampaignControl({ tenantId, db, campaignId, payload: { action }, resumeHook: async () => {}, startCampaign, env: LIVE });
    assert.equal((await call(T1, "pause")).status, 409); // draft cannot be paused
    assert.equal((await call(T1, "resume")).status, 409); // draft cannot be resumed
    assert.equal((await call(T2, "pause")).status, 404); // other tenant
    await updateCampaignState(db, T1, campaignId, { state: "running" });
    assert.equal((await call(T1, "pause")).status, 200);
    assert.equal((await getCampaign(db, T1, campaignId)).state, "paused");
    assert.equal((await call(T1, "resume")).status, 200);
  } finally {
    db.close();
  }
});

/* ── (6) double sends ───────────────────────────────────────────── */

test("deliverApprovedDraft delivers once and ignores a second delivery of the same draft", async () => {
  const db = createDb();
  try {
    const draftId = await pendingDraft(db);
    let sends = 0;
    const run = () => deliverApprovedDraft({
      db, tenantId: T1, draftId, finalBody: CLEAN_BODY, targetState: "approved", decisionSource: "t", env: LIVE,
      send: async () => { sends += 1; return { ok: true, messageId: "m1" }; },
    });
    assert.equal((await run()).status, "sent");
    assert.equal((await run()).status, "not_pending");
    assert.equal(sends, 1);
    const draft = await getDraft(db, T1, draftId);
    assert.equal(draft.state, "sent");
    assert.equal(draft.sentMessageId, "m1");
  } finally {
    db.close();
  }
});

test("campaign recipients are claimed atomically so a retry cannot re-send", async () => {
  const db = createDb();
  try {
    await db.prepare(`INSERT INTO cm_campaigns (campaign_id, tenant_id, title, copy_mode, template_body, state, created_at, updated_at) VALUES ('c1', ?1, 't', 'reusable', 'b', 'running', 1, 1)`).bind(T1).run();
    await upsertCampaignRecipients(db, "c1", T1, [{ leaseId: "a" }, { leaseId: "b" }]);
    assert.deepEqual(await claimCampaignRecipients(db, T1, "c1", ["a", "b"]), ["a", "b"]);
    assert.deepEqual(await claimCampaignRecipients(db, T1, "c1", ["a", "b"]), []);
    assert.deepEqual(await claimCampaignRecipients(db, T2, "c1", ["a"]), []); // wrong tenant
    assert.equal((await listCampaignRecipients(db, T1, "c1", { state: "pending" })).length, 0);
    assert.equal((await listCampaignRecipients(db, T2, "c1")).length, 0);
    await updateCampaignRecipient(db, T2, "c1", "a", { state: "sent" }); // wrong tenant: no-op
    assert.equal((await listCampaignRecipients(db, T1, "c1", { state: "claimed" })).length, 2);
  } finally {
    db.close();
  }
});

function fakeRuntime(db, { sentBodies, optedIn = true, massRows = [{ licenseId: "0xlic", leaseId: "lease_1", conversationId: "conv_1", uloUserId: "ulo_1" }], identities = [{ id: "0xlic", isBound: true, isLeased: true }] }) {
  const subjectId = "uno_1";
  const target = { licenseId: "0xlic", leaseId: "lease_1", conversationId: "conv_1", alias: null, eligibility: { isEligible: true, uloOptedIn: true, unoOptedIn: true } };
  const messages = [];
  const conversation = () => ({
    userRole: "uno",
    conversation: { id: "conv_1", leaseId: "lease_1", licenseId: "0xlic", unoUserId: subjectId, uloUserId: "ulo_1" },
    messages: [...messages],
  });
  return {
    db,
    request: async (_path, { body }) => {
      sentBodies.push(body.body);
      const message = { id: `m_${sentBodies.length}`, conversationId: "conv_1", senderUserId: subjectId, body: body.body, sentAt: new Date().toISOString() };
      messages.push(message);
      return { message };
    },
    sessions: {},
    liveData: {
      readMessagingOptIn: async () => optedIn,
      readMassMessageRecipients: async () => massRows,
      readLicenseIdentities: async () => identities,
      readOwnedMessagingTarget: async () => target,
      readMessagingConversation: async () => conversation(),
    },
    requireTenantSession: async () => ({ subjectId, accessToken: "tok" }),
    close() {},
  };
}

test("sendCommunityOneToOne: concurrent deliveries of one draft POST exactly once", async (t) => {
  const db = createDb();
  try {
    const draftId = await pendingDraft(db, { state: "approved" });
    const sentBodies = [];
    const rt = fakeRuntime(db, { sentBodies });
    const results = await Promise.all([1, 2, 3].map(() =>
      sendCommunityOneToOne({ tenantId: T1, licenseId: "0xlic", conversationId: "conv_1", body: CLEAN_BODY, draftId, env: LIVE, runtime: rt }),
    ));
    if (results.every((r) => r.state === "already_claimed_or_closed" || r.state === "unconfirmed" || r.ok)) {
      assert.equal(sentBodies.length, 1);
      assert.equal(results.filter((r) => r.state === "already_claimed_or_closed").length, 2);
    } else {
      t.diagnostic(JSON.stringify(results));
      assert.fail("unexpected send result");
    }
    // a pending (unapproved) draft can never be sent
    const pending = await pendingDraft(db, { state: "pending" });
    const blocked = await sendCommunityOneToOne({ tenantId: T1, licenseId: "0xlic", conversationId: "conv_1", body: CLEAN_BODY, draftId: pending, env: LIVE, runtime: rt });
    assert.equal(blocked.state, "already_claimed_or_closed");
    assert.equal(sentBodies.length, 1);
  } finally {
    db.close();
  }
});

/* ── (7) webhook SSRF ───────────────────────────────────────────── */

test("webhook URL validation blocks private, loopback, metadata and non-https targets", async () => {
  for (const url of [
    "http://example.com/hook",
    "https://localhost/hook",
    "https://127.0.0.1/hook",
    "https://10.0.0.5/hook",
    "https://192.168.1.1/hook",
    "https://172.16.0.1/hook",
    "https://169.254.169.254/latest/meta-data",
    "https://100.64.0.1/hook",
    "https://[::1]/hook",
    "https://[fd00::1]/hook",
    "https://[::ffff:127.0.0.1]/hook",
    "https://2130706433/hook",
    "https://0x7f.0.0.1/hook",
    "https://metadata.google.internal/hook",
    "https://user:pw@example.com/hook",
    "https://example.com:8443/hook",
    "ftp://example.com/hook",
    "not a url",
  ]) {
    assert.equal(validateWebhookUrl(url).ok, false, url);
  }
  assert.equal(validateWebhookUrl("https://grokbot.example.com/api/cm?x=1").ok, true);
  assert.equal(isBlockedIp("8.8.8.8"), false);
  assert.equal(isBlockedIp("1.1.1.1"), false);

  const publicLookup = async () => [{ address: "93.184.216.34" }];
  assert.equal((await assertSafeWebhookTarget("https://hook.example.com/x", { lookupImpl: publicLookup })).ok, true);
  // DNS pointing at a private address (rebinding) is refused, as is a failed lookup.
  assert.equal((await assertSafeWebhookTarget("https://hook.example.com/x", { lookupImpl: async () => [{ address: "93.184.216.34" }, { address: "10.0.0.1" }] })).ok, false);
  assert.equal((await assertSafeWebhookTarget("https://hook.example.com/x", { lookupImpl: async () => { throw new Error("ENOTFOUND"); } })).ok, false);
});

test("dispatchCommunityWebhook refuses stored private URLs and never follows redirects", async () => {
  const db = createDb();
  const secret = "0123456789abcdef0123456789abcdef";
  try {
    await upsertWebhookConfig(db, T1, { webhookUrl: "https://169.254.169.254/latest", enabled: true });
    let called = false;
    const blocked = await dispatchCommunityWebhook({ db, tenantId: T1, event: "draft.pending", payload: {}, secret, fetchImpl: async () => { called = true; return new Response("{}"); } });
    assert.equal(blocked.dispatched, false);
    assert.equal(called, false);

    await upsertWebhookConfig(db, T1, { webhookUrl: "https://hook.example.com/x", enabled: true });
    let init = null;
    await dispatchCommunityWebhook({
      db, tenantId: T1, event: "draft.pending", payload: {}, secret,
      lookupImpl: async () => [{ address: "93.184.216.34" }],
      fetchImpl: async (_u, i) => { init = i; return new Response("{}", { status: 200 }); },
    });
    assert.equal(init.redirect, "manual");
    assert.ok(init.signal);
  } finally {
    db.close();
  }
});

/* ── (8) tenant scoping fails closed ────────────────────────────── */

test("drafts are tenant scoped: another tenant gets 404 and nothing is resumed", async () => {
  const db = createDb();
  try {
    const draftId = await pendingDraft(db);
    const res = await json(await handleDraftDecision({ env: LIVE,
      tenantId: T2, db, draftId, payload: { decision: "approve" }, source: "operator_ui",
      resumeHook: async () => assert.fail("must not resume"),
    }));
    assert.equal(res.status, 404);
    assert.equal((await json(await handleDraftDecision({ env: LIVE, tenantId: null, db, draftId, payload: { decision: "approve" }, source: "x", resumeHook: async () => {} }))).status, 403);
  } finally {
    db.close();
  }
});

test("GrokBot automation fails closed when no tenant is configured", async () => {
  const secret = "0123456789abcdef0123456789abcdef";
  const timestamp = String(Date.now());
  const signature = signGrokBotRequest({ secret, timestamp, method: "GET", path: `/api/automation/community/pending?tenantId=${T2}`, rawBody: "" });
  const request = new Request(`https://manage.unetwork.io/api/automation/community/pending?tenantId=${T2}`, {
    method: "GET",
    headers: { [GROK_TIMESTAMP_HEADER]: timestamp, [GROK_SIGNATURE_HEADER]: signature },
  });
  // Valid signature, caller-chosen tenant, no tenant configured: must be refused
  // (previously the caller-supplied tenantId was trusted).
  await assert.rejects(
    requireGrokBotAutomation(request, {
      processEnv: { NODEHUB_GROK_BOT_HMAC_SECRET: secret, UNETWORK_ALLOWED_ORIGINS: "https://manage.unetwork.io" },
    }),
    (error) => error.code === "GROK_COMMUNITY_TENANT_NOT_CONFIGURED" && error.status === 503,
  );
});

/* ── (9) GrokBot route runs voice/lint checks ───────────────────── */

test("GrokBot decisions lint the final body on approve and edit, and cannot override flags", async () => {
  const db = createDb();
  try {
    const flaggedId = await pendingDraft(db, { body: DASHY_BODY });
    const hooks = [];
    const resumeHook = async (token, payload) => hooks.push({ token, payload });

    // approve of a flagged ORIGINAL body is refused (previously skipped lint)
    let res = await json(await handleDraftDecision({ env: LIVE, tenantId: T1, db, draftId: flaggedId, payload: { decision: "approve" }, source: "grokbot", allowLintOverride: false, resumeHook }));
    assert.equal(res.status, 422);
    assert.ok(res.body.error.flags.includes("forbidden_dash"));
    // allowFlags from the bot is ignored
    res = await json(await handleDraftDecision({ env: LIVE, tenantId: T1, db, draftId: flaggedId, payload: { decision: "approve", allowFlags: true }, source: "grokbot", allowLintOverride: false, resumeHook }));
    assert.equal(res.status, 422);
    // an edit that is still flagged is refused too
    res = await json(await handleDraftDecision({ env: LIVE, tenantId: T1, db, draftId: flaggedId, payload: { decision: "edit", body: DASHY_BODY, allowFlags: true }, source: "grokbot", allowLintOverride: false, resumeHook }));
    assert.equal(res.status, 422);
    assert.equal(hooks.length, 0);

    // a clean edit passes
    res = await json(await handleDraftDecision({ env: LIVE, tenantId: T1, db, draftId: flaggedId, payload: { decision: "edit", body: CLEAN_BODY }, source: "grokbot", allowLintOverride: false, resumeHook }));
    assert.equal(res.status, 200);
    assert.equal(hooks[0].payload.action, "edit");
    assert.equal(hooks[0].payload.decisionSource, "grokbot");

    // the operator UI may knowingly override flags
    const other = await pendingDraft(db, { body: DASHY_BODY });
    res = await json(await handleDraftDecision({ env: LIVE, tenantId: T1, db, draftId: other, payload: { decision: "approve", allowFlags: true }, source: "operator_ui", allowLintOverride: true, resumeHook }));
    assert.equal(res.status, 200);
  } finally {
    db.close();
  }
});

/* ── Round 2 (Codex re-review of PR #231) ───────────────────────── */

const OTHER_BODY = "Hey there, quick update from our team. Thanks for running a node with us!";

function massRuntime(db, { optedIn = true, own = ["lease_a", "lease_b"], posts, conversations, postImpl = null } = {}) {
  const massRows = own.map((id) => ({ licenseId: `0x${id}`, leaseId: id, conversationId: `conv_${id}`, uloUserId: `ulo_${id}` }));
  const identities = own.map((id) => ({ id: `0x${id}`, isBound: true, isLeased: true }));
  return {
    db,
    request: async (path, init) => {
      if (path.includes("messaging_mass_message_send")) {
        posts.push(init.body.leaseIds);
        if (postImpl) return postImpl(init.body);
        return { sentCount: init.body.leaseIds.length };
      }
      return path.includes("&id=gt.") ? [] : conversations(); // messaging_conversations_list (keyset pages)
    },
    sessions: {},
    liveData: {
      readMessagingOptIn: async () => optedIn,
      readMassMessageRecipients: async () => massRows,
      readLicenseIdentities: async () => identities,
    },
    requireTenantSession: async () => ({ subjectId: "uno_1", accessToken: "tok" }),
    close() {},
  };
}

test("community sends are not gated on live-messaging flags; kill switches still gate every path", async () => {
  const db = createDb();
  try {
    // No UNETWORK_LIVE_* flags at all: the gate is open and sends go through.
    assert.deepEqual(communityDispatchGate({}), { ok: true });
    const sentBodies = [];
    const rt = fakeRuntime(db, { sentBodies });
    const one = await sendCommunityOneToOne({ tenantId: T1, licenseId: "0xlic", conversationId: "conv_1", body: CLEAN_BODY, env: {}, runtime: rt });
    assert.equal(one.state, "sent");
    assert.equal(sentBodies.length, 1);
    const posts = [];
    const mass = massRuntime(db, { posts, conversations: () => [] });
    const chunk = await sendBroadcastChunk({ tenantId: T1, leaseIds: ["lease_a"], body: OTHER_BODY, env: {}, runtime: mass });
    assert.notEqual(chunk.gated, true);
    assert.equal(posts.length, 1);
    // Both kill switches still block every path, with or without the live flags.
    for (const k of ["NODEHUB_COMMUNITY_KILL_SWITCH", "NODEHUB_GROK_BROADCAST_KILL_SWITCH"]) {
      for (const base of [{}, LIVE]) {
        const env = { ...base, [k]: "1" };
        assert.equal(communityDispatchGate(env).state, "kill_switch");
        const blocked = await sendCommunityOneToOne({ tenantId: T1, licenseId: "0xlic", conversationId: "conv_1", body: OTHER_BODY, env, runtime: rt });
        assert.equal(blocked.state, "kill_switch");
        const c = await sendBroadcastChunk({ tenantId: T1, leaseIds: ["lease_a"], body: DASHY_BODY, env, runtime: mass });
        assert.equal(c.gated, true);
      }
    }
    assert.equal(sentBodies.length, 1);
    assert.equal(posts.length, 1);
  } finally {
    db.close();
  }
});

test("delivery bypassed the messaging opt-in: one-to-one and broadcast refuse when not opted in", async () => {
  const db = createDb();
  try {
    const sentBodies = [];
    const rt = fakeRuntime(db, { sentBodies, optedIn: false });
    await assert.rejects(
      sendCommunityOneToOne({ tenantId: T1, licenseId: "0xlic", conversationId: "conv_1", body: CLEAN_BODY, env: LIVE, runtime: rt }),
      (e) => e.code === "MY_OPT_IN_REQUIRED",
    );
    assert.equal(sentBodies.length, 0);
    const posts = [];
    const mass = massRuntime(db, { optedIn: false, posts, conversations: () => [] });
    await assert.rejects(
      sendBroadcastChunk({ tenantId: T1, leaseIds: ["lease_a"], body: OTHER_BODY, env: LIVE, runtime: mass }),
      (e) => e.code === "MY_OPT_IN_REQUIRED",
    );
    assert.equal(posts.length, 0);
    // the opt-in is re-read on every call (checked at dispatch time on each retry)
    let optIn = true;
    const flip = fakeRuntime(db, { sentBodies });
    flip.liveData.readMessagingOptIn = async () => optIn;
    const ok = await sendCommunityOneToOne({ tenantId: T1, licenseId: "0xlic", conversationId: "conv_1", body: CLEAN_BODY, env: LIVE, runtime: flip });
    assert.equal(ok.ok, true);
    optIn = false;
    await assert.rejects(
      sendCommunityOneToOne({ tenantId: T1, licenseId: "0xlic", conversationId: "conv_1", body: OTHER_BODY, env: LIVE, runtime: flip }),
      (e) => e.code === "MY_OPT_IN_REQUIRED",
    );
  } finally {
    db.close();
  }
});

test("campaign accepted client-supplied leases outside the tenant: broadcast chunk posts only the tenant's own leases", async () => {
  const db = createDb();
  try {
    const posts = [];
    const mass = massRuntime(db, { posts, conversations: () => [] });
    const res = await sendBroadcastChunk({ tenantId: T1, leaseIds: ["lease_a", "lease_FOREIGN"], body: OTHER_BODY, env: LIVE, runtime: mass });
    assert.deepEqual(posts, [["lease_a"]]);
    assert.deepEqual(res.ineligibleLeaseIds, ["lease_FOREIGN"]);
    const none = await sendBroadcastChunk({ tenantId: T1, leaseIds: ["lease_FOREIGN"], body: OTHER_BODY, env: LIVE, runtime: mass });
    assert.equal(none.code, "NO_ELIGIBLE_RECIPIENTS");
    assert.equal(posts.length, 1);
  } finally {
    db.close();
  }
});

test("campaign accepted client-supplied leases outside the tenant: create ignores them and discards client bodies", async () => {
  const db = createDb();
  try {
    const mass = massRuntime(db, { posts: [], conversations: () => [] });
    const resolveRecipients = (o) => resolveTenantRecipients({ ...o, runtime: mass });
    const payload = {
      title: "T", templateBody: CLEAN_BODY, copyMode: "ai_adapted",
      recipients: [{ leaseId: "lease_a", body: "INJECTED UNREVIEWED COPY" }, { leaseId: "lease_FOREIGN" }],
    };
    const res = await json(await handleCampaignCreate({ tenantId: T1, db, payload, startCampaign: async () => "r", env: LIVE, resolveRecipients }));
    assert.equal(res.status, 201);
    assert.equal(res.body.campaign.totalCount, 1);
    assert.equal(res.body.ignoredCount, 1);
    const rows = await listCampaignRecipients(db, T1, res.body.campaign.campaignId);
    assert.deepEqual(rows.map((r) => r.leaseId), ["lease_a"]);
    assert.equal(rows[0].body, null);

    const onlyForeign = await json(await handleCampaignCreate({ tenantId: T1, db, payload: { ...payload, recipients: [{ leaseId: "lease_FOREIGN" }] }, startCampaign: async () => "r", env: LIVE, resolveRecipients }));
    assert.equal(onlyForeign.status, 422);
    // fails closed when recipient truth cannot be read (not opted in)
    const closed = massRuntime(db, { optedIn: false, posts: [], conversations: () => [] });
    const refused = await json(await handleCampaignCreate({ tenantId: T1, db, payload, startCampaign: async () => "r", env: LIVE, resolveRecipients: (o) => resolveTenantRecipients({ ...o, runtime: closed }) }));
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error.code, "MY_OPT_IN_REQUIRED");
  } finally {
    db.close();
  }
});

test("ai_adapted copy was sent unreviewed: the adapted-copy lint gate flags unsafe bodies", () => {
  assert.deepEqual(adaptedCopyFlags(OTHER_BODY), []);
  assert.ok(adaptedCopyFlags(DASHY_BODY).includes("forbidden_dash"));
  assert.ok(adaptedCopyFlags("").includes("empty_body"));
  // the workflow runs this gate when copy is generated and again before every send
  const src = readFileSync(path.resolve(__dirname, "../workflows/community/broadcast-campaign.ts"), "utf8");
  assert.equal((src.match(/adaptedCopyFlags\(body\)/g) ?? []).length, 2);
});

test("reusable broadcast marked unverified deliveries as sent: only confirmed leases are reported delivered", async () => {
  const db = createDb();
  try {
    const posts = [];
    let sentAt = null;
    // provider says 2 sent, but readback only shows lease_a's conversation
    const conversations = () => sentAt ? [{ id: "conv_lease_a", lastMessageBody: OTHER_BODY, lastMessageAt: new Date(sentAt).toISOString() }] : [];
    const mass = massRuntime(db, { posts, conversations, postImpl: (b) => { sentAt = Date.now(); return { sentCount: b.leaseIds.length }; } });
    const res = await sendBroadcastChunk({ tenantId: T1, leaseIds: ["lease_a", "lease_b"], body: OTHER_BODY, env: LIVE, runtime: mass });
    assert.equal(res.ok, true);
    assert.deepEqual(res.deliveredLeaseIds, ["lease_a"]);
    assert.deepEqual(res.unconfirmedLeaseIds, ["lease_b"]);

    // POST error with nothing verified: throws, and carries the unverified leases
    const failing = massRuntime(db, { posts: [], conversations: () => [], postImpl: () => { throw Object.assign(new Error("boom"), { code: "PROVIDER_HTTP_500", status: 500 }); } });
    await assert.rejects(
      sendBroadcastChunk({ tenantId: T1, leaseIds: ["lease_a", "lease_b"], body: OTHER_BODY, env: LIVE, runtime: failing }),
      (e) => e.code === "PROVIDER_HTTP_500" && e.unconfirmedLeaseIds.length === 2,
    );
  } finally {
    db.close();
  }
});

test("reusable broadcast re-POSTed without reconciling: already delivered conversations are not posted again", async () => {
  const db = createDb();
  try {
    const posts = [];
    const conversations = () => [{ id: "conv_lease_a", lastMessageBody: OTHER_BODY, lastMessageAt: new Date().toISOString() }];
    const mass = massRuntime(db, { posts, conversations });
    const res = await sendBroadcastChunk({ tenantId: T1, leaseIds: ["lease_a", "lease_b"], body: OTHER_BODY, env: LIVE, runtime: mass });
    assert.deepEqual(posts, [["lease_b"]]); // lease_a already has this message
    assert.ok(res.deliveredLeaseIds.includes("lease_a"));
    assert.deepEqual(res.unconfirmedLeaseIds, ["lease_b"]);

    // read-only reconcile of a previously unconfirmed delivery never POSTs
    const posts2 = [];
    const rec = massRuntime(db, { posts: posts2, conversations });
    const out = await confirmBroadcastDelivery({ tenantId: T1, items: [{ leaseId: "lease_a", body: OTHER_BODY }, { leaseId: "lease_b", body: OTHER_BODY }], runtime: rec });
    assert.deepEqual(out.deliveredLeaseIds, ["lease_a"]);
    assert.equal(posts2.length, 0);
  } finally {
    db.close();
  }
});

test("adapted path used licenseId: recipient.leaseId: the workflow resolves the license from the tenant's recipient rows", async () => {
  const db = createDb();
  try {
    const mass = massRuntime(db, { posts: [], conversations: () => [] });
    const { allowed } = await resolveTenantRecipients({ tenantId: T1, leaseIds: ["lease_a"], runtime: mass });
    assert.equal(allowed[0].licenseId, "0xlease_a");
    assert.notEqual(allowed[0].licenseId, allowed[0].leaseId);
    const src = readFileSync(path.resolve(__dirname, "../workflows/community/broadcast-campaign.ts"), "utf8");
    assert.ok(!/licenseId:\s*recipient\.leaseId/.test(src));
    assert.ok(/licenseId:\s*target\.licenseId/.test(src));
  } finally {
    db.close();
  }
});
