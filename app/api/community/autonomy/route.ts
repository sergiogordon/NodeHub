import { connection } from "next/server";
import {
  communityErrorResponse,
  communityJson,
  requireCommunityOperator,
} from "../../../../server/vercel/community-api-auth.mjs";
import {
  getAutonomySettings,
  upsertAutonomySettings,
  type AutonomyMode,
  type BroadcastAutonomyMode,
} from "../../../../server/vercel/community-store.mjs";

const AUTONOMY_MODES = new Set<string>(["review", "guardrailed", "autopilot"]);
const BROADCAST_MODES = new Set<string>(["review", "confirm"]);

export async function GET(request: Request) {
  await connection();
  try {
    const auth = await requireCommunityOperator(request);
    if (auth.response) return auth.response;
    const { tenantId, db } = auth;

    const autonomy = await getAutonomySettings(db, tenantId!);
    return communityJson({ autonomy });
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

    let payload: {
      welcomesMode?: string;
      checkinsMode?: string;
      repliesMode?: string;
      broadcastsMode?: string;
      dailyAutoCap?: number;
    };
    try {
      payload = await request.json();
    } catch {
      return communityJson({ error: { code: "INVALID_JSON_BODY" } }, 400);
    }

    if (payload?.broadcastsMode === "autopilot") {
      return communityJson(
        {
          error: {
            code: "BROADCAST_AUTOPILOT_FORBIDDEN",
            message: "Broadcasts cannot be set to autopilot; use 'review' or 'confirm'.",
          },
        },
        400,
      );
    }

    const patch: {
      welcomesMode?: AutonomyMode;
      checkinsMode?: AutonomyMode;
      repliesMode?: AutonomyMode;
      broadcastsMode?: BroadcastAutonomyMode;
      dailyAutoCap?: number;
    } = {};

    for (const key of ["welcomesMode", "checkinsMode", "repliesMode"] as const) {
      const value = payload?.[key];
      if (value !== undefined) {
        if (typeof value !== "string" || !AUTONOMY_MODES.has(value)) {
          return communityJson({ error: { code: "INVALID_AUTONOMY_MODE", field: key } }, 400);
        }
        patch[key] = value as AutonomyMode;
      }
    }

    if (payload?.broadcastsMode !== undefined) {
      if (typeof payload.broadcastsMode !== "string" || !BROADCAST_MODES.has(payload.broadcastsMode)) {
        return communityJson({ error: { code: "INVALID_AUTONOMY_MODE", field: "broadcastsMode" } }, 400);
      }
      patch.broadcastsMode = payload.broadcastsMode as BroadcastAutonomyMode;
    }

    if (payload?.dailyAutoCap !== undefined) {
      const cap = Number(payload.dailyAutoCap);
      if (!Number.isFinite(cap) || cap < 0) {
        return communityJson({ error: { code: "INVALID_DAILY_AUTO_CAP" } }, 400);
      }
      patch.dailyAutoCap = cap;
    }

    const autonomy = await upsertAutonomySettings(db, tenantId!, patch);
    return communityJson({ autonomy });
  } catch (error) {
    return communityErrorResponse(error);
  }
}
