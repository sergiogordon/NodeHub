/** Route handlers for `/eve/v1/*` (server/agent/gateway.mjs). */
import { entryPoints } from "./entry.mjs";

const handle = (request) => entryPoints().agent(request);

export const GET = handle;
export const POST = handle;
