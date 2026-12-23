import { connection } from "next/server";
import {
  communityErrorResponse,
  communityJson,
  requireCommunityOperator,
} from "../../../../server/vercel/community-api-auth.mjs";
import { getCommunityAnalytics } from "../../../../server/vercel/community-store.mjs";

export async function GET(request: Request) {
  await connection();
  try {
    const auth = await requireCommunityOperator(request);
    if (auth.response) return auth.response;
    const { tenantId, db } = auth;

    const url = new URL(request.url);
    const daysParam = url.searchParams.get("days");
    const days = daysParam ? Number(daysParam) : 30;

    const analytics = await getCommunityAnalytics(db, tenantId!, { days });
    return communityJson({ analytics });
  } catch (error) {
    return communityErrorResponse(error);
  }
}
