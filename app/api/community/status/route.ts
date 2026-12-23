import { connection } from "next/server";
import {
  communityErrorResponse,
  communityJson,
  requireCommunityOperator,
} from "../../../../server/vercel/community-api-auth.mjs";
import { BRIEF_STALE_MS } from "../../../../server/vercel/community-ai.mjs";
import {
  getAutonomySettings,
  getCommunityAnalytics,
  getLatestBrief,
  getWebhookConfig,
  listCampaigns,
  listDrafts,
  listTickets,
} from "../../../../server/vercel/community-store.mjs";

export async function GET(request: Request) {
  await connection();
  try {
    const auth = await requireCommunityOperator(request);
    if (auth.response) return auth.response;
    const { tenantId, db } = auth;

    const [drafts, campaigns, tickets, latestBrief, webhookConfig, autonomy, analytics] =
      await Promise.all([
        listDrafts(db, tenantId!, { limit: 100 }),
        listCampaigns(db, tenantId!, { limit: 50 }),
        listTickets(db, tenantId!, { limit: 50 }),
        getLatestBrief(db, tenantId!),
        getWebhookConfig(db, tenantId!),
        getAutonomySettings(db, tenantId!),
        getCommunityAnalytics(db, tenantId!, { days: 30 }),
      ]);

    const isStale = !latestBrief || Date.now() - latestBrief.publishedAt > BRIEF_STALE_MS;

    return communityJson({
      enabled: true,
      generationAvailable: true,
      drafts,
      campaigns,
      tickets,
      latestBrief: latestBrief ? { ...latestBrief, isStale } : null,
      webhookConfig,
      autonomy,
      analytics,
    });
  } catch (error) {
    return communityErrorResponse(error);
  }
}
