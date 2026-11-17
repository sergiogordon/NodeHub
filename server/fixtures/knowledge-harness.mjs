// Local authenticated acceptance harness. Every external response is synthetic.
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createBffRequestHandler } from "../bff.mjs";
import { runNodeHandler } from "../runtime/http-bridge.mjs";
import { createSqliteD1 } from "../storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "../storage/migration-fixtures.mjs";
import { LUNA_TERMS } from "../support-ai-settings.mjs";
export const syntheticPNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4////fwAJ+wP9KobjigAAAABJRU5ErkJggg==";
export async function knowledgeHarness({
  db,
  subject = "knowledge-owner",
  origin = "http://localhost:5173",
  imageGate = true,
  guideGate = false,
} = {}) {
  if (!db) {
    db = createSqliteD1();
    db.exec(readMigrationSql());
  }
  const account = privateKeyToAccount(generatePrivateKey());
  const state = {
    cookie: "",
    calls: [],
    aiEgress: [],
    extraction: "Restart the app and check your connection.",
    onGeneration: null,
  };
  const env = {
    NODE_ENV: "development",
    BFF_MODE: "live",
    UNETWORK_ALLOWED_ORIGINS: origin,
    NODEHUB_STORAGE_KEY: "ab".repeat(32),
    DB: db,
    SUPPORT_ASSIST_SELF_SERVICE: "1",
    SUPPORT_KNOWLEDGE_IMAGE_APPROVED: imageGate ? "1" : "0",
    SUPPORT_KNOWLEDGE_GUIDE_APPROVED: guideGate ? "1" : "0",
  };
  const record = () => ({
    conversation: {
      id: "knowledge-conversation",
      licenseId: "knowledge-license",
      leaseId: "knowledge-lease",
      unoUserId: subject,
      uloUserId: "synthetic-ulo",
      unoBlockedAt: null,
      uloBlockedAt: null,
      createdAt: "2026-09-01T00:00:00Z",
      updatedAt: new Date().toISOString(),
    },
    userRole: "uno",
    myOptIn: true,
    theirOptIn: true,
    isArchived: false,
    hasMore: false,
    messages: [
      {
        id: "knowledge-message",
        conversationId: "knowledge-conversation",
        senderUserId: "synthetic-ulo",
        body: "How can I check my connection?",
        sentAt: new Date(Date.now() - 1000).toISOString(),
        readAt: null,
      },
    ],
  });
  const upstreamFetch = async (url, options = {}) => {
    const parsed = new URL(url),
      rpc = parsed.pathname.split("/").at(-1);
    if (parsed.hostname === "api.openai.com") state.aiEgress.push(parsed.pathname);
    if (state.externalFetch && ["vision.googleapis.com", "oauth2.googleapis.com"].includes(parsed.hostname)) return state.externalFetch(url, options);
    if (parsed.hostname === "api.openai.com") {
      if (rpc === "gpt-6-luna")
        return Response.json({ object: "model", id: "gpt-6-luna" });
      const body = JSON.parse(options.body);
      state.calls.push({ path: parsed.pathname, body });
      if (rpc === "input_tokens")
        return Response.json({ input_tokens: state.inputTokens ?? 16000 });
      assert.equal(rpc, "responses");
      assert.equal(body.store, false);
      assert.equal(body.tools, undefined);
      const image = Array.isArray(body.input);
      let output;
      if (image)
        output =
          body.input[0].content[0].type === "input_file"
            ? {
                pages: state.pdfPages ?? [
                  { page: 1, text: "Restart the app.", uncertain: false },
                  { page: 2, text: state.extraction, uncertain: true },
                ],
              }
            : { text: state.extraction, uncertain: true };
      else {
        const packet = JSON.parse(body.input);
        if (state.onGeneration) await state.onGeneration(packet);
        const policy =
          packet.policies.find((p) => p.policyId.startsWith("tenant-")) ??
          packet.policies[0];
        output = {
          replyNeeded: true,
          intent: "general",
          issueSummary: "Synthetic connection question",
          customerDraft: policy.content,
          escalationRecommended: false,
          escalationReason: null,
          missingFacts: [],
          usedPolicyIds: [policy.policyId],
          claimSupport: [
            { claim: policy.content, sourceIds: [policy.policyId] },
          ],
          toneCheck: {
            enthusiastic: true,
            sympathetic: true,
            naturalSpokenEnglish: true,
            personableCare: true,
            revised: false,
          },
        };
      }
      return Response.json({
        status: "completed",
        usage: { input_tokens: 16000, output_tokens: 100 },
        output: [
          {
            type: "message",
            content: [{ type: "output_text", text: JSON.stringify(output) }],
          },
        ],
      });
    }
    if (rpc === "token")
      return Response.json({
        access_token: "synthetic-access",
        refresh_token: "synthetic-refresh",
        expires_in: 3600,
        token_type: "bearer",
        user: { id: subject },
      });
    if (rpc === "user") {
      const sub = `web3:ethereum:${account.address.toLowerCase()}`;
      return Response.json({
        id: subject,
        identities: [
          {
            id: sub,
            user_id: subject,
            provider: "web3",
            identity_data: { sub },
          },
        ],
      });
    }
    if (rpc === "licenses_get_all_ids")
      return Response.json([
        {
          id: "knowledge-license",
          alias: "Synthetic node",
          isBound: true,
          isLeased: true,
          attested: null,
        },
      ]);
    if (rpc === "licenses_get_licenses")
      return Response.json([
        {
          id: "knowledge-license",
          alias: "Synthetic node",
          ownerWalletAddress: account.address,
          isLeased: true,
          leaseUserId: "synthetic-ulo",
          flagged: true,
          isOnline: true,
          uptime: 0.98,
        },
      ]);
    if (rpc === "get_lease_id_by_license")
      return Response.json({
        leaseCode: "knowledge-lease",
        startAt: "2026-09-01T00:00:00Z",
        endAt: "2027-09-01T00:00:00Z",
        sharePercentage: 37,
        minUptimePercentage: 60,
      });
    if (rpc === "messaging_conversation_get_for_lease")
      return Response.json(record().conversation);
    if (rpc === "messaging_conversations_list")
      return Response.json([{ ...record().conversation }]);
    if (rpc === "messaging_contact_eligibility_get")
      return Response.json([
        {
          activeLeaseId: "knowledge-lease",
          conversationId: "knowledge-conversation",
          isEligible: true,
          reason: "OK",
          unoUserId: subject,
          uloUserId: "synthetic-ulo",
          unoOptedIn: true,
          uloOptedIn: true,
        },
      ]);
    if (rpc === "messaging_conversation_get") return Response.json(record());
    if (rpc === "statistics_license_daily") return Response.json([]);
    if (rpc === "kyc_get_status")
      return Response.json({ status: "unknown", isVerified: false });
    if (rpc === "rewards_get_withdrawals") return Response.json([]);
    if (rpc === "wallet_settings_get")
      return Response.json([
        {
          walletAddress: account.address,
          licenseLeaseDefaultSharePercentage: 37,
          licenseLeaseDefaultDurationMonths: 12,
          licenseLeaseDefaultMinUptimePercentage: 60,
          licenseMarketplaceOn: false,
        },
      ]);
    if (["messaging_opt_in_get"].includes(rpc)) return Response.json(false);
    if (
      [
        "rewards_get_balance",
        "licenses_get_activation_credits_balance",
      ].includes(rpc)
    )
      return Response.json(0);
    if (
      [
        "licenses_get_activation_credits_transactions",
        "licenses_get_groups",
        "licenses_get_ban_list",
        "licenses_get_uno_summary",
        "rewards_get_allocations",
        "rewards_get_allocations_summary",
        "statistics_incentives_by_hour",
        "statistics_withdrawals_summary",
        "statistics_fleet_summary",
        "statistics_license_performance",
        "licenses_get_settings",
      ].includes(rpc)
    )
      return Response.json([]);
    throw new Error(`Unexpected synthetic upstream ${rpc}`);
  };
  let handler = createBffRequestHandler({ env, upstreamFetch, now: () => Date.parse("2026-10-15T00:00:00.000Z") });
  const call = async (
    path,
    body,
    { cookie = state.cookie, requestOrigin = origin } = {},
  ) => {
    const response = await runNodeHandler(
      handler,
      new Request(origin + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          origin: requestOrigin,
          cookie,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    const cookies = response.headers.getSetCookie();
    if (cookies.length)
      state.cookie = cookies.map((c) => c.split(";")[0]).join("; ");
    return { status: response.status, body: await response.json(), response };
  };
  const challenge = await call("/api/auth/challenge", {
    address: account.address,
    chainId: 1,
  });
  assert.equal(challenge.status, 200);
  const verified = await call("/api/auth/verify", {
    message: challenge.body.message,
    signature: await account.signMessage({ message: challenge.body.message }),
  });
  assert.equal(verified.status, 200);
  const row = await db
    .prepare("SELECT id FROM accounts WHERE unetwork_subject = ?")
    .bind(subject)
    .first();
  const setup = async () => {
    const saved = await call("/api/settings/luna", {
      action: "save_key",
      revision: null,
      apiKey: "sk-syntheticKnowledgeKey123456789",
    });
    assert.equal(saved.status, 200);
    const enabled = await call("/api/settings/luna", {
      action: "enable",
      revision: saved.body.data.revision,
      termsVersion: LUNA_TERMS.version,
      dataConsent: true,
      budgetConsent: true,
    });
    assert.equal(enabled.status, 200);
  };
  return {
    db,
    account,
    subject,
    state,
    env,
    upstreamFetch,
    call,
    setup,
    tenantId: row.id,
    session: { tenantId: row.id, subjectId: subject },
    restart() {
      handler = createBffRequestHandler({ env, upstreamFetch, now: () => Date.parse("2026-10-15T00:00:00.000Z") });
    },
    handler: () => handler,
    origin,
  };
}
