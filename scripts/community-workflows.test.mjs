import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  GROK_SIGNATURE_HEADER,
  GROK_TIMESTAMP_HEADER,
  verifyGrokBotRequest,
} from "../server/ulo-reply-hmac.mjs";
import {
  BRIEF_STALE_MS,
  OFFICIAL_COMMUNITY_URLS,
  draftCommunityMessage,
  lintCommunityDraft,
  triageInboundMessage,
} from "../server/vercel/community-ai.mjs";
import {
  countTodayAutoSentDrafts,
  createCampaign,
  createDraft,
  createTicket,
  getAutonomySettings,
  getCampaign,
  getCommunityAnalytics,
  getDraft,
  getLatestBrief,
  getTicket,
  getWebhookConfig,
  listCampaignRecipients,
  listDrafts,
  listTickets,
  listUloDirectory,
  updateCampaignRecipient,
  updateDraftDecision,
  updateTicketState,
  upsertAutonomySettings,
  upsertBrief,
  upsertCampaignRecipients,
  upsertUloNote,
  upsertWebhookConfig,
} from "../server/vercel/community-store.mjs";
import {
  COMMUNITY_WEBHOOK_USER_AGENT,
  dispatchCommunityWebhook,
} from "../server/vercel/community-webhook.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATION_0068_PATH = path.resolve(__dirname, "../migrations/0068_community_workflows.sql");
const MIGRATION_0069_PATH = path.resolve(__dirname, "../migrations/0069_community_phase5.sql");

/**
 * Lightweight D1-compatible wrapper around node:sqlite DatabaseSync(":memory:")
 * initialized with migrations/0068_community_workflows.sql and 0069_community_phase5.sql.
 */
function createInMemoryCommunityDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(readFileSync(MIGRATION_0068_PATH, "utf8"));
  sqlite.exec(readFileSync(MIGRATION_0069_PATH, "utf8"));

  const normalizeSql = (sql) => sql.replace(/\?(\d+)/g, "?$1");

  return {
    prepare(sql) {
      const stmt = sqlite.prepare(normalizeSql(sql));
      return {
        bind(...params) {
          const bound = params.map((p) => (p === undefined ? null : p));
          return {
            async run() {
              const info = stmt.run(...bound);
              return { success: true, meta: { changes: info.changes } };
            },
            async first() {
              const row = stmt.get(...bound);
              return row ?? null;
            },
            async all() {
              const results = stmt.all(...bound);
              return { results };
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

/* ── 1. lintCommunityDraft ──────────────────────────────────────── */

test("lintCommunityDraft passes a clean, natural, contracted 3-sentence draft", () => {
  const result = lintCommunityDraft(
    "Hey there, we've checked on your node and it's online now. You're all set on our end. Hang in there!",
  );
  assert.equal(result.ok, true);
  assert.deepEqual(result.flags, []);
  assert.equal(result.sentenceCount, 3);
  assert.equal(result.sergsCall, false);
});

test("lintCommunityDraft flags dashes, semicolons, curly quotes, missing contractions, and robotic phrases", () => {
  const samples = [
    ["em-dash", "We checked your node — it looks good. You've got this!"],
    ["en-dash", "We checked your node – it looks good. You've got this!"],
    ["spaced hyphen", "We checked your node - it looks good. You've got this!"],
    ["semicolon", "We checked your node; it looks good. You've got this!"],
    ["curly single quote", "You\u2019re all set on our end. You've got this!"],
    ["curly double quote", "Check \u201Cmanage\u201D on your dashboard. You've got this!"],
    ["uncontracted", "I am checking on your license right now. You've got this!"],
    ["robotic phrase", "Kindly check your dashboard for updates. You've got this!"],
  ];

  const expectedFlag = {
    "em-dash": "forbidden_dash",
    "en-dash": "forbidden_dash",
    "spaced hyphen": "forbidden_dash",
    semicolon: "forbidden_semicolon",
    "curly single quote": "curly_quotes",
    "curly double quote": "curly_quotes",
    uncontracted: "missing_contraction",
    "robotic phrase": "robotic_phrase",
  };

  for (const [label, body] of samples) {
    const res = lintCommunityDraft(body);
    assert.equal(res.ok, false, `Expected ${label} to fail lint`);
    assert.ok(
      res.flags.includes(expectedFlag[label]),
      `Expected ${label} to include ${expectedFlag[label]}, got ${JSON.stringify(res.flags)}`,
    );
  }
});

test("lintCommunityDraft enforces Serg's Call hard-stop detection on inbound and draft text", () => {
  const fromInbound = lintCommunityDraft(
    "We're reviewing your account right now. We'll follow up soon. Hang in there!",
    { inboundText: "Can I get a refund or back pay for my missed week?" },
  );
  assert.equal(fromInbound.sergsCall, true);
  assert.ok(fromInbound.flags.includes("sergs_call"));

  const fromDraft = lintCommunityDraft(
    "We'll send compensation to your payout address soon. Hang in there!",
  );
  assert.equal(fromDraft.sergsCall, true);
  assert.ok(fromDraft.flags.includes("sergs_call"));
});

test("lintCommunityDraft enforces 7-day uptime rule and blocks 30-day/fleet uptime", () => {
  // Routine reply must not mention uptime
  const routine = lintCommunityDraft(
    "Your 7-day uptime is 98% right now. You've got this!",
    { isUptimeQuestion: false },
  );
  assert.ok(routine.flags.includes("unexpected_uptime_mention"));

  // Broadcast item must not mention uptime even if isUptimeQuestion is set
  const broadcast = lintCommunityDraft(
    "Your 7-day uptime is 98% this week. You've got this!",
    { isUptimeQuestion: true, kind: "broadcast_item" },
  );
  assert.ok(broadcast.flags.includes("unexpected_uptime_mention"));

  // Explicit uptime question allows 7-day uptime
  const allowed = lintCommunityDraft(
    "Your 7-day uptime is at 96% right now, which looks solid. Keep up the great work!",
    { isUptimeQuestion: true },
  );
  assert.equal(allowed.ok, true, `Unexpected flags: ${JSON.stringify(allowed.flags)}`);

  // 30-day or fleet uptime is always forbidden
  const forbidden30d = lintCommunityDraft(
    "Your 30-day uptime is 95% right now. Keep up the great work!",
    { isUptimeQuestion: true },
  );
  assert.ok(forbidden30d.flags.includes("forbidden_30d_or_fleet_uptime"));

  const forbiddenFleet = lintCommunityDraft(
    "Fleet uptime is looking steady today. Keep up the great work!",
    { isUptimeQuestion: true },
  );
  assert.ok(forbiddenFleet.flags.includes("forbidden_30d_or_fleet_uptime"));
});

test("lintCommunityDraft detects repeated URLs, period after URL, and claim follow-up ask", () => {
  const repeated = lintCommunityDraft(
    `You can check ${OFFICIAL_COMMUNITY_URLS.manage} anytime for your node status. You've got this!`,
    {
      recentMessages: [
        { direction: "outbound", body: `Please visit ${OFFICIAL_COMMUNITY_URLS.manage}/ first? No, ${OFFICIAL_COMMUNITY_URLS.manage}` },
      ],
    },
  );
  assert.ok(repeated.flags.includes("repeated_link"));
  assert.deepEqual(repeated.repeatedUrls, [OFFICIAL_COMMUNITY_URLS.manage]);

  const periodAfterUrl = lintCommunityDraft(
    `You can check ${OFFICIAL_COMMUNITY_URLS.manage}. That page shows your status. You've got this!`,
  );
  assert.ok(periodAfterUrl.flags.includes("period_after_url"));

  const missingClaimAsk = lintCommunityDraft(
    `Head over to ${OFFICIAL_COMMUNITY_URLS.claim} to file your early match form. You've got this!`,
  );
  assert.ok(missingClaimAsk.flags.includes("missing_claim_followup_ask"));

  const validClaim = lintCommunityDraft(
    `Head over to ${OFFICIAL_COMMUNITY_URLS.claim} to file your early match form, and let us know once you've submitted. You've got this!`,
  );
  assert.ok(!validClaim.flags.includes("missing_claim_followup_ask"));
});

test("lintCommunityDraft flags briefs older than 3 days as brief_stale", () => {
  const now = 1_760_000_000_000;
  const fresh = lintCommunityDraft(
    "We're checking on that update for you now. Hang in there!",
    { now, briefPublishedAt: now - (BRIEF_STALE_MS - 60_000) },
  );
  assert.ok(!fresh.flags.includes("brief_stale"));

  const stale = lintCommunityDraft(
    "We're checking on that update for you now. Hang in there!",
    { now, briefPublishedAt: now - (BRIEF_STALE_MS + 1) },
  );
  assert.ok(stale.flags.includes("brief_stale"));
});

/* ── 2. triageInboundMessage & draftCommunityMessage (mocked) ───── */

test("triageInboundMessage forces hold_for_serg and urgent priority on Serg's Call keywords", async () => {
  let capturedCall = null;
  const result = await triageInboundMessage({
    tenantId: "acct_1234567890abcdef1234567890abcdef",
    inboundText: "Please approve my claim and send the refund to my USDC address.",
    recentMessages: [{ direction: "inbound", body: "Following up on my claim" }],
    licenseContext: { licenseAlias: "Node-Alpha" },
    brief: { title: "Daily Brief", body: "All systems nominal." },
    generateTextImpl: async (args) => {
      capturedCall = args;
      return {
        output: {
          intent: "other",
          priority: "low",
          sergsCall: false,
          isUptimeQuestion: false,
          isWithdrawal: false,
          recommendedAction: "draft_reply",
          summary: "User asked about claim",
        },
        response: { id: "gen_triage_1" },
      };
    },
  });

  assert.ok(capturedCall);
  assert.equal(capturedCall.providerOptions.gateway.zeroDataRetention, true);
  assert.equal(result.sergsCall, true);
  assert.equal(result.priority, "urgent");
  assert.equal(result.recommendedAction, "hold_for_serg");
  assert.equal(result.generationId, "gen_triage_1");
});

test("draftCommunityMessage injects 7-day uptime, avoids stale brief body, and runs lintCommunityDraft", async () => {
  let capturedPrompt = "";
  const stalePublishedAt = Date.now() - (BRIEF_STALE_MS + 10_000);

  const res = await draftCommunityMessage({
    tenantId: "acct_1234567890abcdef1234567890abcdef",
    kind: "inbound_reply",
    inboundText: "Why are my rewards low? Is my uptime okay?",
    recentMessages: [
      { direction: "outbound", body: `Check ${OFFICIAL_COMMUNITY_URLS.manage} for node health.` },
    ],
    licenseContext: { uptime7d: 0.94 },
    brief: {
      title: "Old Brief",
      body: "SECRET_STALE_BRIEF_CONTENT_SHOULD_NOT_BE_SENT",
      publishedAt: stalePublishedAt,
    },
    isFirstReply: false,
    isUptimeQuestion: true,
    generateTextImpl: async (args) => {
      capturedPrompt = args.prompt;
      return {
        text: "Your 7-day uptime is sitting at 94% right now, and you can check the manage page I shared earlier. Keep up the great work!",
        response: { id: "gen_draft_1" },
      };
    },
  });

  assert.match(capturedPrompt, /7-day uptime is 94%/);
  assert.match(capturedPrompt, /URLs already sent in this thread \(DO NOT repeat\): https:\/\/manage\.unetwork\.io/);
  assert.match(capturedPrompt, /Daily Unetwork Brief is stale/);
  assert.ok(!capturedPrompt.includes("SECRET_STALE_BRIEF_CONTENT_SHOULD_NOT_BE_SENT"));

  assert.equal(res.generationId, "gen_draft_1");
  assert.ok(res.flags.includes("brief_stale"));
  assert.ok(!res.flags.includes("unexpected_uptime_mention"));
  assert.ok(!res.flags.includes("repeated_link"));
});

/* ── 3. community-store.mjs CRUD against SQLite ─────────────────── */

test("community-store.mjs CRUD for briefs, drafts, campaigns, tickets, and webhooks", async () => {
  const db = createInMemoryCommunityDb();
  const tenantId = "acct_1234567890abcdef1234567890abcdef";

  try {
    // Briefs: upsertBrief + revision increment + getLatestBrief
    const b1 = await upsertBrief(db, {
      id: "brief_1",
      tenantId,
      source: "telegram",
      title: "Brief v1",
      body: "Initial brief body",
      publishedAt: 1000,
    });
    assert.equal(b1.revision, 1);
    assert.equal(b1.title, "Brief v1");

    const b1Updated = await upsertBrief(db, {
      id: "brief_1",
      tenantId,
      source: "telegram",
      title: "Brief v2",
      body: "Updated brief body",
      publishedAt: 2000,
    });
    assert.equal(b1Updated.revision, 2);
    assert.equal(b1Updated.title, "Brief v2");

    await upsertBrief(db, {
      id: "brief_2",
      tenantId,
      source: "telegram",
      title: "Latest Brief",
      body: "Newest brief",
      publishedAt: 3000,
    });
    const latest = await getLatestBrief(db, tenantId);
    assert.equal(latest.id, "brief_2");
    assert.equal(latest.title, "Latest Brief");

    // Drafts: createDraft + updateDraftDecision + listDrafts
    const draft = await createDraft(db, {
      draftId: "draft_1",
      tenantId,
      workflowRunId: "run_1",
      hookToken: "cm-draft:draft_1",
      kind: "inbound_reply",
      licenseId: "0x7fdd1234567890ccf1",
      licenseAlias: "Node-1",
      conversationId: "conv_1",
      inboundPreview: "How do I withdraw?",
      body: "We're checking on that for you now. Hang in there!",
      flags: ["brief_stale"],
      modelId: "openai/gpt-6.1-terra",
    });
    assert.equal(draft.state, "pending");
    assert.deepEqual(draft.flags, ["brief_stale"]);

    const decided = await updateDraftDecision(db, tenantId, "draft_1", {
      state: "edited",
      body: "We're checking on your withdrawal now. Hang in there!",
      decisionSource: "grokbot",
    });
    assert.equal(decided.state, "edited");
    assert.equal(decided.decisionSource, "grokbot");
    assert.equal((await getDraft(db, tenantId, "draft_1")).state, "edited");
    assert.equal((await listDrafts(db, tenantId, { state: "edited" })).length, 1);

    // Campaigns: createCampaign + upsertCampaignRecipients + updateCampaignRecipient
    const camp = await createCampaign(db, {
      campaignId: "camp_1",
      tenantId,
      title: "Weekly Update",
      segment: { status: "active" },
      copyMode: "ai_adapted",
      templateBody: "Quick update for this week. Keep up the great work!",
      totalCount: 2,
    });
    assert.equal(camp.state, "draft");
    assert.equal((await getCampaign(db, tenantId, "camp_1")).totalCount, 2);

    await upsertCampaignRecipients(db, "camp_1", tenantId, [
      { leaseId: "lease_1", contactId: "c_1", licenseAlias: "Alpha" },
      { leaseId: "lease_2", contactId: "c_2", licenseAlias: "Beta" },
    ]);
    await updateCampaignRecipient(db, tenantId, "camp_1", "lease_1", {
      state: "sent",
      body: "Personalized Alpha update. Keep up the great work!",
      messageId: "msg_101",
    });
    const recipients = await listCampaignRecipients(db, tenantId, "camp_1");
    assert.equal(recipients.length, 2);
    const sentRecipient = recipients.find((r) => r.leaseId === "lease_1");
    assert.equal(sentRecipient.state, "sent");
    assert.equal(sentRecipient.messageId, "msg_101");

    // Tickets: createTicket + updateTicketState + listTickets
    const ticket = await createTicket(db, {
      ticketId: "tkt_1",
      tenantId,
      licenseId: "0x7fdd1234567890ccf1",
      conversationId: "conv_1",
      triggerCode: "sergs_call",
      summary: "ULO requested back pay",
      evidence: { inboundMessageId: "msg_9" },
    });
    assert.equal(ticket.state, "open");
    assert.deepEqual(ticket.evidence, { inboundMessageId: "msg_9" });

    const resolved = await updateTicketState(db, tenantId, "tkt_1", {
      state: "resolved",
      summary: "Serg handled payout",
    });
    assert.equal(resolved.state, "resolved");
    assert.equal((await getTicket(db, tenantId, "tkt_1")).summary, "Serg handled payout");
    assert.equal((await listTickets(db, tenantId, { state: "resolved" })).length, 1);

    // Webhooks: upsertWebhookConfig + getWebhookConfig
    const wh1 = await upsertWebhookConfig(db, tenantId, {
      webhookUrl: "https://grokbot.example.com/hooks/cm?v=1",
      enabled: true,
      events: ["draft.pending"],
    });
    assert.equal(wh1.enabled, true);
    assert.deepEqual(wh1.events, ["draft.pending"]);

    const wh2 = await upsertWebhookConfig(db, tenantId, {
      webhookUrl: "https://grokbot.example.com/hooks/cm?v=2",
      enabled: false,
      events: ["draft.pending", "ticket.open"],
    });
    assert.equal(wh2.enabled, false);
    assert.equal((await getWebhookConfig(db, tenantId)).webhookUrl, "https://grokbot.example.com/hooks/cm?v=2");
  } finally {
    db.close();
  }
});

/* ── 4. dispatchCommunityWebhook HMAC-SHA256 verification ───────── */

test("dispatchCommunityWebhook signs payload with valid HMAC-SHA256 headers and verifies cleanly", async () => {
  const db = createInMemoryCommunityDb();
  const tenantId = "acct_1234567890abcdef1234567890abcdef";
  const secret = "0123456789abcdef0123456789abcdef";
  const fixedNow = 1_760_000_000_000;

  try {
    // Unconfigured webhook returns reason
    const unconfigured = await dispatchCommunityWebhook({
      db,
      tenantId,
      event: "draft.pending",
      payload: { hello: "world" },
      secret,
    });
    assert.deepEqual(unconfigured, { dispatched: false, reason: "webhook_not_configured" });

    await upsertWebhookConfig(db, tenantId, {
      webhookUrl: "https://grokbot.example.com/api/cm/webhook?source=nodehub",
      enabled: true,
      events: ["draft.pending", "ticket.open"],
    });

    // Unsubscribed event returns reason
    const unsubscribed = await dispatchCommunityWebhook({
      db,
      tenantId,
      event: "campaign.completed",
      payload: { campaignId: "camp_1" },
      secret,
    });
    assert.deepEqual(unsubscribed, { dispatched: false, reason: "event_not_subscribed" });

    // Missing/short secret returns reason
    const missingSecret = await dispatchCommunityWebhook({
      db,
      tenantId,
      event: "draft.pending",
      payload: { draftId: "draft_1" },
      secret: "too-short",
    });
    assert.deepEqual(missingSecret, { dispatched: false, reason: "hmac_secret_missing" });

    // Valid dispatch
    let capturedUrl = null;
    let capturedInit = null;
    const payload = { version: 1, event: "draft.pending", tenantId, draft: { draftId: "draft_1" } };

    const result = await dispatchCommunityWebhook({
      db,
      tenantId,
      event: "draft.pending",
      payload,
      secret,
      now: () => fixedNow,
      lookupImpl: async () => [{ address: "93.184.216.34" }],
      fetchImpl: async (url, init) => {
        capturedUrl = url;
        capturedInit = init;
        return new Response(JSON.stringify({ ok: true }), { status: 202 });
      },
    });

    assert.deepEqual(result, { dispatched: true, ok: true, status: 202 });
    assert.equal(capturedUrl, "https://grokbot.example.com/api/cm/webhook?source=nodehub");
    assert.equal(capturedInit.method, "POST");
    assert.equal(capturedInit.headers["content-type"], "application/json");
    assert.equal(capturedInit.headers["user-agent"], COMMUNITY_WEBHOOK_USER_AGENT);
    assert.equal(capturedInit.headers[GROK_TIMESTAMP_HEADER], String(fixedNow));
    assert.match(capturedInit.headers[GROK_SIGNATURE_HEADER], /^[a-f0-9]{64}$/);
    assert.deepEqual(JSON.parse(capturedInit.body), payload);

    // Cross-verify using verifyGrokBotRequest from server/ulo-reply-hmac.mjs
    const verified = verifyGrokBotRequest({
      secret,
      timestampHeader: capturedInit.headers[GROK_TIMESTAMP_HEADER],
      signatureHeader: capturedInit.headers[GROK_SIGNATURE_HEADER],
      method: "POST",
      path: "/api/cm/webhook?source=nodehub",
      rawBody: capturedInit.body,
      now: () => fixedNow + 1000,
    });
    assert.match(verified.signatureHash, /^[a-f0-9]{64}$/);
  } finally {
    db.close();
  }
});

/* ── 6. Phase 5: Autonomy, ULO Directory, and Analytics ─────────── */

test("community-store.mjs Phase 5 autonomy settings, ULO directory rollup, and analytics", async () => {
  const db = createInMemoryCommunityDb();
  const tenantId = "tenant_phase5";
  try {
    // Autonomy defaults strictly to 'review'
    const initial = await getAutonomySettings(db, tenantId);
    assert.equal(initial.welcomesMode, "review");
    assert.equal(initial.checkinsMode, "review");
    assert.equal(initial.repliesMode, "review");
    assert.equal(initial.broadcastsMode, "review");
    assert.equal(initial.dailyAutoCap, 25);

    await assert.rejects(
      () => upsertAutonomySettings(db, tenantId, { broadcastsMode: "autopilot" }),
      /BROADCAST_AUTOPILOT_FORBIDDEN/,
    );

    const updated = await upsertAutonomySettings(db, tenantId, {
      checkinsMode: "guardrailed",
      repliesMode: "guardrailed",
      broadcastsMode: "confirm",
      dailyAutoCap: 15,
    });
    assert.equal(updated.welcomesMode, "review");
    assert.equal(updated.checkinsMode, "guardrailed");
    assert.equal(updated.repliesMode, "guardrailed");
    assert.equal(updated.broadcastsMode, "confirm");
    assert.equal(updated.dailyAutoCap, 15);

    // Drafts + tickets + ULO notes for directory & analytics
    const d1 = await createDraft(db, {
      tenantId,
      kind: "inbound_reply",
      licenseId: "0x111100000000000000000000000000000000aaaa",
      licenseAlias: "Alpha Node",
      conversationId: "conv_alpha",
      body: "Auto reply",
      autoBody: "Auto reply",
      modelId: "openai/gpt-6.1-terra",
    });
    await updateDraftDecision(db, tenantId, d1.draftId, {
      state: "sent",
      body: "Edited reply",
      decisionSource: "dashboard",
    });

    const d2 = await createDraft(db, {
      tenantId,
      kind: "check_in",
      licenseId: "0x222200000000000000000000000000000000bbbb",
      licenseAlias: "Beta Node",
      conversationId: "conv_beta",
      body: "Check-in auto",
      autoBody: "Check-in auto",
      modelId: "openai/gpt-6.1-terra",
    });
    await updateDraftDecision(db, tenantId, d2.draftId, {
      state: "sent",
      decisionSource: "guardrailed_auto",
    });

    assert.equal(await countTodayAutoSentDrafts(db, tenantId), 1);

    await createTicket(db, {
      tenantId,
      licenseId: "0x111100000000000000000000000000000000aaaa",
      triggerCode: "refund",
      summary: "Needs Serg review",
    });

    await upsertUloNote(db, tenantId, "0x111100000000000000000000000000000000aaaa", {
      note: "VIP operator",
      tags: ["vip", "early-match", "vip"],
    });

    const directory = await listUloDirectory(db, tenantId, { search: "alpha" });
    assert.equal(directory.length, 1);
    assert.equal(directory[0].licenseAlias, "Alpha Node");
    assert.equal(directory[0].note, "VIP operator");
    assert.deepEqual(directory[0].tags, ["vip", "early-match"]);
    assert.equal(directory[0].sentCount, 1);
    assert.equal(directory[0].openTicketCount, 1);

    await createCampaign(db, {
      tenantId,
      title: "Weekly Broadcast",
      templateBody: "Hello ULOs!",
      state: "completed",
      totalCount: 10,
      sentCount: 9,
      skippedCount: 1,
      failedCount: 0,
    });

    const analytics = await getCommunityAnalytics(db, tenantId, { days: 30 });
    assert.equal(analytics.drafts.total, 2);
    assert.equal(analytics.drafts.sent, 2);
    assert.equal(analytics.drafts.edited, 1);
    assert.equal(analytics.drafts.guardrailedAutoSent, 1);
    assert.equal(analytics.drafts.editRate, 0.5);
    assert.equal(analytics.drafts.replyRate, 1);
    assert.equal(analytics.tickets.open, 1);
    assert.equal(analytics.campaigns.delivery.sentCount, 9);
    assert.equal(analytics.aiUsage.totalGenerations, 2);
    assert.equal(analytics.aiUsage.byModel[0].modelId, "openai/gpt-6.1-terra");
  } finally {
    db.close();
  }
});
