/**
 * Paths that belong to the BFF on every runtime.
 *
 * `/api/*` is the application. `/widget.js` is the public dispenser loader,
 * served by the same handler so a partner page can use the short URL the Udash
 * embed uses. Everything else stays on the static asset site.
 */
import { LICENSE_PASS_WIDGET_ROOT_PATH } from "../license-pass-widget.mjs";

export function isApplicationRequestPath(pathname) {
  return typeof pathname === "string" && (pathname.startsWith("/api/") || pathname === LICENSE_PASS_WIDGET_ROOT_PATH);
}
