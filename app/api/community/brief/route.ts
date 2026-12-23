import { connection } from "next/server";
import {
  communityErrorResponse,
  communityJson,
  requireCommunityOperator,
} from "../../../../server/vercel/community-api-auth.mjs";
import { BRIEF_STALE_MS } from "../../../../server/vercel/community-ai.mjs";
import { getLatestBrief, upsertBrief } from "../../../../server/vercel/community-store.mjs";

export async function GET(request: Request) {
  await connection();
  try {
    const auth = await requireCommunityOperator(request);
    if (auth.response) return auth.response;
    const { tenantId, db } = auth;

    const latestBrief = await getLatestBrief(db, tenantId!);
    const isStale = !latestBrief || Date.now() - latestBrief.publishedAt > BRIEF_STALE_MS;

    return communityJson({
      latestBrief: latestBrief ? { ...latestBrief, isStale } : null,
      isStale,
    });
  } catch (error) {
    return communityErrorResponse(error);
  }
}

export async function POST(request: Request) {
  await connection();
  try {
    const auth = await requireCommunityOperator(request);
    if (auth.response) return auth.response;
    const { tenantId, db } = auth;

    let payload: { title?: string; body?: string; publishedAt?: number; source?: string };
    try {
      payload = await request.json();
    } catch {
      return communityJson({ error: { code: "INVALID_JSON_BODY" } }, 400);
    }

    const title = typeof payload?.title === "string" ? payload.title.trim() : "";
    const body = typeof payload?.body === "string" ? payload.body.trim() : "";
    if (!title || !body) {
      return communityJson({ error: { code: "BRIEF_FIELDS_REQUIRED" } }, 400);
    }

    const now = Date.now();
    const publishedAt =
      typeof payload.publishedAt === "number" && Number.isFinite(payload.publishedAt)
        ? payload.publishedAt
        : now;

    const brief = await upsertBrief(db, {
      tenantId: tenantId!,
      source: typeof payload.source === "string" && payload.source.trim() ? payload.source.trim() : "operator_manual",
      title,
      body,
      publishedAt,
      syncedAt: now,
    });

    const isStale = Date.now() - brief.publishedAt > BRIEF_STALE_MS;
    return communityJson({ brief: { ...brief, isStale }, isStale });
  } catch (error) {
    return communityErrorResponse(error);
  }
}
