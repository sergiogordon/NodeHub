/**
 * The only way from a browser to the agent: `/eve/v1/*` on NodeHub's own host.
 *
 * For each request it resolves the owner from the session cookie, checks that
 * the conversation is theirs, rewrites the body to the few fields a chat needs,
 * and forwards it with this project's Vercel OIDC token and the resolved owner.
 * The cookie stops here. The agent trusts the owner headers only from this
 * project's production deployment (agent/lib/identity.ts in the nodehub-agent repository).
 */
import { AGENT_MESSAGE_MAX } from "./config.mjs";

const SESSION_ID = /^[A-Za-z0-9_-]{8,128}$/;
const IDEMPOTENCY = /^[A-Za-z0-9_.:-]{1,256}$/;
const INTERACTION_ID = /^[A-Za-z0-9_.:-]{1,200}$/;
// A question's options are identified by their own words.
const OPTION_ID = /^[^\u0000-\u001f\u007f]{1,200}$/;
const PAGE = /^[A-Za-z ]{1,40}$/;
const LICENSE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const CODE = /^[A-Z0-9_]{1,64}$/;
const MAX_BODY = 32 * 1024;
const PASS_RESPONSE_HEADERS = ["content-type", "x-eve-stream-version", "x-eve-stream-tail-index", "x-eve-observation-key", "x-eve-session-id", "retry-after"];
export const PRINCIPAL_ACCOUNT_HEADER = "x-nodehub-agent-account";
export const PRINCIPAL_SUBJECT_HEADER = "x-nodehub-agent-subject";

class GatewayError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}
const fail = (code, status) => new GatewayError(code, status);

function reply(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}

export function agentRoute(method, pathname) {
  const match = /^\/eve\/v1\/session(?:\/([^/]+)(?:\/(stream|cancel|end))?)?$/.exec(pathname);
  if (!match) return null;
  const [, sessionId, verb] = match;
  if (sessionId !== undefined && !SESSION_ID.test(sessionId)) return null;
  if (sessionId === undefined) return method === "POST" ? { operation: "create", sessionId: null } : null;
  if (verb === "stream") return method === "GET" ? { operation: "stream", sessionId } : null;
  if (method !== "POST") return null;
  return { operation: verb ?? "send", sessionId };
}

/** Text only. Files, tool stubs, callbacks and forwarded identities never pass. */
function messageText(value) {
  let text = value;
  if (Array.isArray(value)) {
    if (value.length !== 1 || value[0]?.type !== "text" || Object.keys(value[0]).some(key => !["type", "text"].includes(key))) throw fail("AGENT_MESSAGE_INVALID", 400);
    text = value[0].text;
  }
  if (typeof text !== "string" || !text.trim() || text.length > AGENT_MESSAGE_MAX) throw fail("AGENT_MESSAGE_INVALID", 400);
  return text;
}

function pageContext(value) {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw fail("AGENT_MESSAGE_INVALID", 400);
  const context = {};
  if (typeof value.page === "string" && PAGE.test(value.page)) context.page = value.page;
  if (typeof value.licenseId === "string" && LICENSE_ID.test(value.licenseId)) context.licenseId = value.licenseId;
  return Object.keys(context).length ? context : undefined;
}

function answers(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 8) throw fail("AGENT_ANSWER_INVALID", 400);
  return value.map(answer => {
    if (!answer || typeof answer !== "object" || !INTERACTION_ID.test(answer.interactionId ?? "")) throw fail("AGENT_ANSWER_INVALID", 400);
    const clean = { interactionId: answer.interactionId };
    if (answer.optionId !== undefined) {
      if (typeof answer.optionId !== "string" || !OPTION_ID.test(answer.optionId)) throw fail("AGENT_ANSWER_INVALID", 400);
      clean.optionId = answer.optionId;
    }
    if (answer.text !== undefined) clean.text = messageText(answer.text);
    return clean;
  });
}

export function cleanBody(operation, body) {
  if (operation === "cancel") return typeof body?.turnId === "string" && INTERACTION_ID.test(body.turnId) ? { turnId: body.turnId } : {};
  if (operation === "end") return {};
  if (!body || typeof body !== "object" || Array.isArray(body)) throw fail("AGENT_MESSAGE_INVALID", 400);
  const clean = {};
  if (body.answers !== undefined && operation === "send") {
    if (body.message !== undefined) throw fail("AGENT_MESSAGE_INVALID", 400);
    clean.answers = answers(body.answers);
  } else clean.message = messageText(body.message);
  const context = pageContext(body.clientContext);
  if (context) clean.clientContext = context;
  if (operation === "send" && body.idempotencyKey !== undefined) {
    if (!IDEMPOTENCY.test(body.idempotencyKey)) throw fail("AGENT_MESSAGE_INVALID", 400);
    clean.idempotencyKey = body.idempotencyKey;
  }
  if (operation === "create" && body.operationId !== undefined) {
    if (!IDEMPOTENCY.test(body.operationId)) throw fail("AGENT_MESSAGE_INVALID", 400);
    clean.operationId = body.operationId;
  }
  return clean;
}

async function readJson(request) {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY) throw fail("AGENT_MESSAGE_INVALID", 413);
  const text = await request.text();
  if (text.length > MAX_BODY) throw fail("AGENT_MESSAGE_INVALID", 413);
  if (!text) return {};
  try { return JSON.parse(text); } catch { throw fail("AGENT_MESSAGE_INVALID", 400); }
}

function streamSearch(url) {
  const search = new URLSearchParams();
  for (const [key, value] of url.searchParams) {
    if (key === "startIndex" && /^-?\d{1,9}$/.test(value)) search.set(key, value);
    else if (["follow", "includeTailIndex"].includes(key) && /^(0|1|true|false)$/.test(value)) search.set(key, value);
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

/**
 * @param gateway  () => Promise<{ authorize, bind, archive, demoEnabled }> from the BFF runtime
 * @param serviceToken  () => Promise<string> this deployment's Vercel OIDC token
 */
export function createAgentGateway({ gateway, serviceToken, agentUrl, origin, fetchImpl = fetch, log = console.error } = {}) {
  return async function handle(request) {
    let url;
    try { url = new URL(request.url); } catch { return reply(400, { error: "AGENT_REQUEST_INVALID" }); }
    const route = agentRoute(request.method, url.pathname);
    if (!route) return reply(404, { error: "APP_ROUTE_NOT_FOUND" });
    const target = agentUrl(), host = origin();
    if (!target || !host) return reply(404, { error: "AGENT_UNAVAILABLE" });
    try {
      // Same rules as every NodeHub command: canonical host, exact Origin, JSON.
      if (url.origin !== host) throw fail("AUTH_ORIGIN_REQUIRED", 421);
      const requestOrigin = request.headers.get("origin"), site = request.headers.get("sec-fetch-site");
      if (requestOrigin !== null && requestOrigin !== host || site !== null && !["same-origin", "none"].includes(site)) throw fail("AUTH_ORIGIN_REQUIRED", 403);
      let body = null;
      if (request.method === "POST") {
        if (requestOrigin !== host) throw fail("AUTH_ORIGIN_REQUIRED", 403);
        if (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") ?? "") && !["cancel", "end"].includes(route.operation)) throw fail("JSON_CONTENT_TYPE_REQUIRED", 415);
        body = cleanBody(route.operation, await readJson(request));
      }
      const access = await gateway();
      const principal = await access.authorize(
        { origin: host, cookieHeader: request.headers.get("cookie") ?? undefined, clientId: request.headers.get("x-real-ip") ?? undefined },
        { operation: route.operation, sessionId: route.sessionId, countsTurn: body?.message !== undefined, spends: body?.answers !== undefined },
      );
      const upstreamPath = route.sessionId === null ? "/eve/v1/session" : `/eve/v1/session/${route.sessionId}${route.operation === "send" ? "" : `/${route.operation}`}`;
      const headers = {
        accept: request.headers.get("accept") ?? "application/json",
        authorization: `Bearer ${await serviceToken()}`,
        [PRINCIPAL_ACCOUNT_HEADER]: principal.accountId,
        [PRINCIPAL_SUBJECT_HEADER]: principal.subjectId,
        ...(body ? { "content-type": "application/json" } : {}),
      };
      const send = (path, init) => fetchImpl(new URL(path, target), { redirect: "manual", cache: "no-store", ...init, headers });
      const upstream = await send(upstreamPath + (route.operation === "stream" ? streamSearch(url) : ""), {
        method: request.method,
        // A create must run to the end: its conversation has to be recorded or ended.
        ...(route.operation === "create" ? {} : { signal: request.signal }), ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (upstream.status >= 300 && upstream.status < 400 || [401, 403].includes(upstream.status)) {
        // The agent refused this deployment, or answered from a login wall. Never the owner's fault.
        log(JSON.stringify({ event: "agent_gateway_refused", status: upstream.status, operation: route.operation }));
        await upstream.body?.cancel();
        throw fail("AGENT_UPSTREAM_UNAVAILABLE", 502);
      }
      if (route.operation === "create") return await bindCreated({ upstream, access, principal, body, send });
      if (route.operation === "end" && (upstream.ok || [404, 409, 410].includes(upstream.status))) await access.archive(principal, route.sessionId);
      return passThrough(upstream);
    } catch (error) {
      const code = typeof error?.code === "string" && CODE.test(error.code) ? error.code : error?.name === "AbortError" ? "AGENT_REQUEST_ABORTED" : "AGENT_UPSTREAM_UNAVAILABLE";
      const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : 502;
      // The client keeps reconnecting a stream on 404; 410 is its "gone, stop".
      if (code === "AGENT_SESSION_NOT_FOUND" && route.operation === "stream") return reply(410, { ok: false, error: "This conversation is no longer available.", code: "session_expired" });
      if (status >= 500) log(JSON.stringify({ event: "agent_gateway_failed", code, status, operation: route.operation }));
      return reply(status, { ok: false, error: code, code });
    }
  };

  async function bindCreated({ upstream, access, principal, body, send }) {
    const text = await upstream.text();
    let created;
    try { created = JSON.parse(text); } catch { throw fail("AGENT_UPSTREAM_UNAVAILABLE", 502); }
    if (!upstream.ok) return reply(upstream.status, { ok: false, error: "AGENT_SESSION_FAILED", code: "AGENT_SESSION_FAILED" });
    if (!SESSION_ID.test(created?.sessionId ?? "")) throw fail("AGENT_UPSTREAM_UNAVAILABLE", 502);
    try { await access.bind(principal, { sessionId: created.sessionId, title: body.message }); }
    catch (error) {
      // An unbound conversation can read nothing, so end it rather than leave it running.
      await send(`/eve/v1/session/${created.sessionId}/end`, { method: "POST", body: "{}" }).catch(() => {});
      throw error;
    }
    return new Response(text, { status: upstream.status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
  }

  function passThrough(upstream) {
    const headers = new Headers({ "cache-control": "no-store, no-transform", "x-content-type-options": "nosniff", "x-accel-buffering": "no" });
    for (const name of PASS_RESPONSE_HEADERS) {
      const value = upstream.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    return new Response(upstream.body, { status: upstream.status, headers });
  }
}
