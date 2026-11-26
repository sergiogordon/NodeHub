import { connection } from "next/server";
import {
  communityErrorResponse,
  communityJson,
  requireGrokBotAutomation,
} from "../../../../../server/vercel/community-api-auth.mjs";
import { BRIEF_STALE_MS } from "../../../../../server/vercel/community-ai.mjs";
import { upsertBrief } from "../../../../../server/vercel/community-store.mjs";

export async function POST(request: Request) {
  await connection();
  try {
    const auth = await requireGrokBotAutomation(request);
    if (auth.response) return auth.response;
    const { tenantId, db, body } = auth;

    const title = typeof body?.title === "string" ? body.title.trim() : "";
    const briefBody = typeof body?.body === "string" ? body.body.trim() : "";
    if (!title || !briefBody) {
      return communityJson({ error: { code: "BRIEF_FIELDS_REQUIRED" } }, 400);
    }

    const now = Date.now();
    const publishedAt =
      typeof body?.publishedAt === "number" && Number.isFinite(body.publishedAt)
        ? body.publishedAt
        : now;
    const source =
      typeof body?.source === "string" && body.source.trim()
        ? body.source.trim()
        : "telegram";

    const brief = await upsertBrief(db, {
      tenantId: tenantId!,
      title,
      body: briefBody,
      publishedAt,
      syncedAt: now,
      source,
    });

    const isStale = Date.now() - brief.publishedAt > BRIEF_STALE_MS;
    return communityJson({ ok: true, brief: { ...brief, isStale }, isStale });
  } catch (error) {
    return communityErrorResponse(error);
  }
}
