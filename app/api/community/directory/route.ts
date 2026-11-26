import { connection } from "next/server";
import {
  communityErrorResponse,
  communityJson,
  requireCommunityOperator,
} from "../../../../server/vercel/community-api-auth.mjs";
import {
  listUloDirectory,
  upsertUloNote,
} from "../../../../server/vercel/community-store.mjs";

export async function GET(request: Request) {
  await connection();
  try {
    const auth = await requireCommunityOperator(request);
    if (auth.response) return auth.response;
    const { tenantId, db } = auth;

    const url = new URL(request.url);
    const search = url.searchParams.get("search") ?? "";
    const limitParam = url.searchParams.get("limit");
    const limit = limitParam ? Number(limitParam) : 100;

    const directory = await listUloDirectory(db, tenantId!, { search, limit });
    return communityJson({ directory });
  } catch (error) {
    return communityErrorResponse(error);
  }
}

export async function PUT(request: Request) {
  await connection();
  try {
    const auth = await requireCommunityOperator(request);
    if (auth.response) return auth.response;
    const { tenantId, db } = auth;

    let payload: { contactId?: string; note?: string; tags?: string[] };
    try {
      payload = await request.json();
    } catch {
      return communityJson({ error: { code: "INVALID_JSON_BODY" } }, 400);
    }

    const contactId = typeof payload?.contactId === "string" ? payload.contactId.trim() : "";
    if (!contactId) {
      return communityJson({ error: { code: "CONTACT_ID_REQUIRED" } }, 400);
    }

    const note = typeof payload?.note === "string" ? payload.note : "";
    const tags = Array.isArray(payload?.tags) ? payload.tags : [];

    const entry = await upsertUloNote(db, tenantId!, contactId, { note, tags });
    return communityJson({ entry });
  } catch (error) {
    return communityErrorResponse(error);
  }
}
