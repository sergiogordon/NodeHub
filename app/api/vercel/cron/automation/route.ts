// Vercel Cron runs every 15 minutes and requires the configured cron secret.
import { connection } from "next/server";
import * as cron from "../../../../../server/vercel/cron-route.mjs";

export const maxDuration = 300;

export async function GET(request: Request) {
  await connection();
  return cron.GET(request);
}
