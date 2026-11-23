/**
 * Route handler for the automation queue consumer (Vercel Queues push mode).
 * The route file must be registered with a `queue/v2beta` trigger for the
 * automation topic. See docs/architecture/vercel-runtime.md.
 */
import { entryPoints } from "./entry.mjs";

export const POST = (request) => entryPoints().queue(request);
