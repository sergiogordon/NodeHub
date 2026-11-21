// Vercel Queues push consumer for topic nodehub-automation (vercel.json trigger).
import * as queue from "../../../../../server/vercel/queue-route.mjs";

// At least QUEUE_VISIBILITY_TIMEOUT_SECONDS (300) in server/vercel/entry.mjs.
export const maxDuration = 300;

export const POST = queue.POST;
