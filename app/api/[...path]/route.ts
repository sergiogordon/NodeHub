// The NodeHub API on Vercel Functions (server/vercel/entry.mjs). proxy.ts only
// lets requests reach this route when NODEHUB_ORIGIN_URL is unset; while it is
// set, /api/* is still forwarded to the Cloudflare Worker.
import { connection } from "next/server";
import * as bff from "../../../server/vercel/bff-route.mjs";

export const maxDuration = 60;

// `connection()` keeps every method at request time under cacheComponents
// (a GET handler would otherwise be a prerender candidate).
const atRequestTime = (handler: (request: Request) => Promise<Response>) => async (request: Request) => {
  await connection();
  return handler(request);
};

export const GET = atRequestTime(bff.GET);
export const HEAD = atRequestTime(bff.HEAD);
export const POST = atRequestTime(bff.POST);
export const PUT = atRequestTime(bff.PUT);
export const PATCH = atRequestTime(bff.PATCH);
export const DELETE = atRequestTime(bff.DELETE);
export const OPTIONS = atRequestTime(bff.OPTIONS);
