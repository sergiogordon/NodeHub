/**
 * Lets an agent request use the same routes and services as the owner's
 * browser, without a cookie.
 *
 * A context is recognised by object identity in a private WeakMap, never by a
 * field on it, so nothing a client can send (header, cookie, body) can make
 * one. It names exactly one account and one owner subject; every resolution
 * re-reads the live, durable session and refuses any other subject.
 */
import { ProviderError } from "../provider-http.mjs";

export function createAgentContexts() {
  const contexts = new WeakMap();
  return Object.freeze({
    create({ accountId, subjectId, origin, cookieHeader = "" }) {
      const context = Object.freeze({ origin, cookieHeader, clientId: `agent:${accountId}` });
      contexts.set(context, Object.freeze({ accountId, subjectId }));
      return context;
    },
    get(context) { return context && typeof context === "object" ? contexts.get(context) ?? null : null; },
  });
}

/** The wallet-session broker, with agent contexts resolved to the owner's own durable session. */
export function withAgentContexts(sessions, contexts) {
  const own = (scope, session) => {
    if (!session || session.tenantId !== scope.accountId || session.subjectId !== scope.subjectId) throw new ProviderError("AGENT_OWNER_MISMATCH", 403);
    return session;
  };
  return Object.freeze({
    ...sessions,
    async requireSession(context) {
      const scope = contexts.get(context);
      return scope ? own(scope, await sessions.requireTenantSession(scope.accountId)) : sessions.requireSession(context);
    },
    currentSession(context) {
      if (contexts.get(context)) throw new ProviderError("SIGN_IN_REQUIRED", 401);
      return sessions.currentSession(context);
    },
    assertCurrentSession(context, expected) {
      const scope = contexts.get(context);
      if (!scope) return sessions.assertCurrentSession(context, expected);
      sessions.assertCurrentTenantSession(scope.accountId, own(scope, expected));
    },
    confirmationSessionKey(context, expected) {
      const scope = contexts.get(context);
      return scope ? sessions.tenantConfirmationSessionKey(scope.accountId, own(scope, expected)) : sessions.confirmationSessionKey(context, expected);
    },
    async session(context) {
      if (contexts.get(context)) throw new ProviderError("SIGN_IN_REQUIRED", 401);
      return sessions.session(context);
    },
    async logout(context) {
      if (contexts.get(context)) throw new ProviderError("SIGN_IN_REQUIRED", 401);
      return sessions.logout(context);
    },
  });
}
