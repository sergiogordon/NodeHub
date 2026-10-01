/**
 * Node HTTP boundary for the NodeHub BFF.
 *
 * The runtime layer owns the transport concerns every runtime must provide the
 * same way: canonical host enforcement, HSTS, static asset serving, and the
 * last-resort error response. `cloudflare-runtime.mjs` implements the same
 * contract over the Web platform.
 */
import { isApplicationRequestPath } from "./application-paths.mjs";

export const INTERNAL_ERROR_BODY = '{"error":{"code":"INTERNAL_SERVER_ERROR"}}';
export const HSTS_MAX_AGE = "max-age=31536000";

export function createNodeRequestHandler({ api, site, host, log = console.error }) {
  return (req, res) => {
    if (req.headers.host !== host) { res.writeHead(421); res.end(); return; }
    res.setHeader("strict-transport-security", HSTS_MAX_AGE);
    Promise.resolve().then(() => isApplicationRequestPath(req.url?.split("?")[0]) ? api(req, res) : site(req, res)).catch(() => {
      log(JSON.stringify({ event: "request_failed" }));
      // Once a response has started, appending a JSON error would hand the client
      // a declared-success body with stray JSON; destroy the partial response instead.
      if (res.headersSent) { res.destroy(); return; }
      res.writeHead(500, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(INTERNAL_ERROR_BODY);
    });
  };
}
