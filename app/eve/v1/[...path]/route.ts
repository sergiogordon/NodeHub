// The authenticated gateway between the owner's browser and the agent project.
// It streams, so it lives beside the buffered API instead of inside it.
import { connection } from "next/server";
import * as agent from "../../../../server/vercel/agent-route.mjs";

// The agent renews a followed stream about once a minute.
export const maxDuration = 120;

const atRequestTime = (handler: (request: Request) => Promise<Response>) => async (request: Request) => {
  await connection();
  return handler(request);
};

export const GET = atRequestTime(agent.GET);
export const POST = atRequestTime(agent.POST);
