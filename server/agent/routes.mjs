/** HTTP surface of the agent on the BFF. See service.mjs for who may call what. */
import { randomBytes } from "node:crypto";
import { ProviderError } from "../provider-http.mjs";
import { AGENT_READS } from "./reads.mjs";

export const AGENT_ROUTE_PREFIX = "/api/agent/";
const SERVICE_PREFIX = "/api/agent/v1/";
const MAX_BODY = 32 * 1024;
const CODE = /^[A-Z0-9_]{1,64}$/;
const fail = (code, status) => new ProviderError(code, status);

export async function handleAgentRoute({ agent, req, res, url, requestId, allowedOrigin, hostOrigin, requestOrigin, sessionContext, json, errorBody, readJsonBody, mode, demo }) {
  const ok = data => json(res, 200, { version: 1, ok: true, data }, requestId, allowedOrigin);
  try {
    if (!["live", "fixture"].includes(mode)) throw fail("AGENT_UNAVAILABLE", 404);
    if (url.search) throw fail("AGENT_INPUT_INVALID", 400);
    if (url.pathname.startsWith(SERVICE_PREFIX)) {
      // Server to server. A browser never has a reason to be here.
      if (req.method !== "POST") throw fail("METHOD_NOT_ALLOWED", 405);
      if (requestOrigin !== undefined || req.headers.cookie !== undefined || req.headers["sec-fetch-site"] !== undefined) throw fail("AGENT_SERVICE_UNAUTHORIZED", 401);
      if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw fail("JSON_CONTENT_TYPE_REQUIRED", 415);
      const call = { tool: agent.callTool, runtime: agent.runtime, usage: agent.reportUsage }[url.pathname.slice(SERVICE_PREFIX.length)];
      if (!call) throw fail("APP_ROUTE_NOT_FOUND", 404);
      ok(await call(req.headers.authorization, await readJsonBody(req, MAX_BODY), { waitUntil: req.waitUntil }));
      return;
    }
    if (!hostOrigin || (requestOrigin && requestOrigin !== hostOrigin) || req.headers["sec-fetch-site"] === "cross-site") throw fail("AUTH_ORIGIN_REQUIRED", 403);
    const options = { demo };
    const read = req.method === "GET";
    if (!read && req.method !== "POST") throw fail("METHOD_NOT_ALLOWED", 405);
    if (!read && (requestOrigin !== hostOrigin || !/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? ""))) throw fail("AUTH_ORIGIN_REQUIRED", 403);
    const action = /^\/api\/agent\/actions\/([A-Za-z0-9_-]{1,64})(\/decision)?$/.exec(url.pathname);
    if (read && url.pathname === "/api/agent/status") return ok(await agent.status(sessionContext, options));
    if (read && url.pathname === "/api/agent/conversations") return ok(await agent.conversations(sessionContext, options));
    if (!read && url.pathname === "/api/agent/settings") return ok(await agent.setModel(sessionContext, await readJsonBody(req, 1024), options));
    if (read && action && !action[2]) return ok(await agent.getAction(sessionContext, action[1], options));
    const lease = /^\/api\/agent\/lease-reviews\/([A-Za-z0-9_-]{1,64})(?:\/items(?:\/([A-Za-z0-9_-]{1,128}))?)?$/.exec(url.pathname);
    if (read && lease) return ok(url.pathname.includes("/items") ? await agent.leaseReviewItems(sessionContext, lease[1], lease[2] ?? "", options) : await agent.leaseReview(sessionContext, lease[1], options));
    const revoke = /^\/api\/agent\/actions\/([A-Za-z0-9_-]{1,64})\/(list|stop)(?:\/(\d{1,6}))?$/.exec(url.pathname);
    if (read && revoke?.[2] === "list") return ok(await agent.leaseRevokeList(sessionContext, revoke[1], revoke[3] === undefined ? -1 : Number(revoke[3]), options));
    if (!read && revoke?.[2] === "stop" && revoke[3] === undefined) return ok(await agent.leaseRevokeStop(sessionContext, revoke[1], await readJsonBody(req, 64), options));
    if (!read && action?.[2]) return ok(await agent.decideAction(sessionContext, action[1], await readJsonBody(req, 1024), options));
    throw fail("APP_ROUTE_NOT_FOUND", 404);
  } catch (error) {
    const code = typeof error?.code === "string" && CODE.test(error.code) ? error.code : "AGENT_REQUEST_FAILED";
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : 502;
    if (status >= 500) console.error(JSON.stringify({ event: "agent_request_failed", code, status, route: url.pathname.replace(/(actions|lease-reviews)\/[^/]+(\/items)?.*/, "$1/:id") }));
    json(res, status, { ...errorBody(code), ...(typeof error?.field === "string" ? { field: error.field } : {}) }, requestId, allowedOrigin);
  }
}

/** Runs one GET through the same handler a browser request takes, as the owner in `context`. */
export function createInternalReader({ handle, requests, origin, demo = false, extraPaths = [] }) {
  const prefixes = new Set([...extraPaths, ...Object.values(AGENT_READS).map(definition => {
    try { return definition.path({ licenseId: "x", page: 1, query: "", status: "all", days: 30, window: "7d", conversationId: null }).split("?")[0]; }
    catch { return null; }
  })]);
  return async function readRoute(path, context, waitUntil) {
    // Only catalogue routes; a path can never be chosen by a caller.
    if (!prefixes.has(path.split("?")[0])) throw fail("AGENT_READ_NOT_ALLOWED", 500);
    const { res, finished, body } = captureResponse();
    const req = {
      method: "GET", url: path,
      headers: { host: new URL(origin).host, origin, accept: "application/json" },
      socket: { remoteAddress: demo ? "127.0.0.1" : undefined },
      async *[Symbol.asyncIterator]() { /* no body */ },
      // Background index work a read starts must outlive the answer, as for a browser read.
      ...(typeof waitUntil === "function" ? { waitUntil } : {}),
    };
    requests.set(req, context);
    const publish = await handle(req, res);
    if (typeof publish === "function") await publish();
    await finished;
    let parsed = null;
    try { parsed = JSON.parse(body()); } catch { /* handled by the caller as an unavailable read */ }
    // The synthetic thread is marked unsendable; the fixture sender below stands in for it.
    if (demo && path.startsWith("/api/licenses/messaging?") && parsed?.data) parsed.data.sendingEnabled = true;
    return { status: res.statusCode, body: parsed };
  };
}

function captureResponse() {
  let text = "", done;
  const finished = new Promise(resolve => { done = resolve; });
  const headers = new Map();
  const res = {
    statusCode: 200, headersSent: false,
    setHeader: (name, value) => { headers.set(String(name).toLowerCase(), value); },
    getHeader: name => headers.get(String(name).toLowerCase()),
    removeHeader: name => { headers.delete(String(name).toLowerCase()); },
    write(chunk) { text += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"); return true; },
    end(chunk) { if (chunk !== undefined) res.write(chunk); res.headersSent = true; done(); return res; },
    on() { return res; }, once() { return res; }, destroy() { done(); },
  };
  return { res, finished, body: () => text };
}

/** Fixture runs only: a synthetic conversation with the same read, preview and confirm contract. Sends nothing. */
export function createFixtureAgentMessaging({ readRoute }) {
  return Object.freeze({
    async read(context, params) {
      const { status, body } = await readRoute(`/api/licenses/messaging?${params}`, context);
      if (status !== 200) throw fail(body?.error?.code ?? "MESSAGING_REQUEST_FAILED", status);
      return body;
    },
    async preview(context, { licenseId, page, body }) {
      const { data } = await this.read(context, new URLSearchParams({ licenseId, page: String(page) }));
      const confirmationId = randomBytes(32).toString("base64url");
      fixtureSends.set(confirmationId, { body });
      return { confirmationId, draftScope: data.draftScope, latestMessageId: data.conversation?.messages?.at(-1)?.id ?? null };
    },
    async outcome(_context, confirmationId) { return this.confirm(_context, { confirmationId }); },
    async confirm(_context, { confirmationId }) {
      return fixtureSends.has(confirmationId) ? { state: "verified", messageId: `fixture-${confirmationId.slice(0, 8)}`, sentAt: new Date().toISOString() } : { state: "unconfirmed" };
    },
  });
}
const fixtureSends = new Map();
