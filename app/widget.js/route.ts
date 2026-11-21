// The public License Pass dispenser loader, served by the same BFF handler.
import { connection } from "next/server";
import * as bff from "../../server/vercel/bff-route.mjs";

export async function GET(request: Request) {
  await connection();
  return bff.GET(request);
}

export async function HEAD(request: Request) {
  await connection();
  return bff.HEAD(request);
}
