/**
 * Route handler for the `*\/15` automation cron. Vercel Cron sends a GET with
 * `Authorization: Bearer ${CRON_SECRET}`; anything else is refused before the
 * database is opened. See docs/architecture/vercel-runtime.md.
 */
import { entryPoints } from "./entry.mjs";

export const GET = (request) => entryPoints().cron(request);
