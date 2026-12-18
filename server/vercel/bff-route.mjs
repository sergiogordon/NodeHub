/**
 * Route handlers for `/api/*` and `/widget.js`. Re-export from a Next.js
 * catch-all route file; that file must declare its own segment config
 * (`runtime = "nodejs"`, `dynamic = "force-dynamic"`, `maxDuration`), because
 * Next.js reads it statically from the route file. See docs/architecture/vercel-runtime.md.
 */
import { entryPoints } from "./entry.mjs";
import { createPreviewDemo } from "./preview-demo.mjs";

const handle = createPreviewDemo(process.env) ?? (request => entryPoints().bff(request));

export const GET = handle;
export const HEAD = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
export const OPTIONS = handle;
