import { connection } from "next/server";
import {
  communityErrorResponse,
  communityJson,
  requireGrokBotAutomation,
} from "../../../../../server/vercel/community-api-auth.mjs";
import { BRIEF_STALE_MS } from "../../../../../server/vercel/community-ai.mjs";
import {
  buildApprovalCardPayload,
  getLatestBrief,
  listDrafts,
  listTickets,
} from "../../../../../server/vercel/community-store.mjs";

export async function GET(request: Request) {
  await connection();
  try {
    const auth = await requireGrokBotAutomation(request);
    if (auth.response) return auth.response;
    const { tenantId, db } = auth;

    const [pendingDrafts, openTickets, latestBrief] = await Promise.all([
      listDrafts(db, tenantId!, { state: "pending", limit: 50 }),
      listTickets(db, tenantId!, { state: "open", limit: 50 }),
      getLatestBrief(db, tenantId!),
    ]);

    const briefStale = !latestBrief || Date.now() - latestBrief.publishedAt > BRIEF_STALE_MS;

    const drafts = pendingDrafts.map((draft) => ({
      ...buildApprovalCardPayload({ event: "draft.pending", tenantId: tenantId!, draft }),
      briefStale,
    }));

    const tickets = openTickets.map((ticket) => ({
      ...buildApprovalCardPayload({ event: "ticket.open", tenantId: tenantId!, ticket }),
      briefStale,
    }));

    return communityJson({
      tenantId,
      briefStale,
      latestBrief: latestBrief ? { ...latestBrief, isStale: briefStale } : null,
      drafts,
      tickets,
    });
  } catch (error) {
    return communityErrorResponse(error);
  }
}
