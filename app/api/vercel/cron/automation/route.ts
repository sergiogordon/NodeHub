// Vercel Cron (*/15, vercel.json). Refuses anything without Bearer CRON_SECRET.
import { connection } from "next/server";
import * as cron from "../../../../../server/vercel/cron-route.mjs";

export const maxDuration = 300;

export async function GET(request: Request) {
  await connection();
  return cron.GET(request);
}
