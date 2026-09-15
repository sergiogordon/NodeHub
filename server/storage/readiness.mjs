/**
 * Which stores are durable enough for public hosting.
 *
 * Public hosting is not a property of the runtime; it is a property of where
 * the state lives. A Cloudflare Worker can host the BFF perfectly well while
 * the tenant directory and observed earning history are still in-memory, and
 * the result is worse than not hosting it at all: sign-in would succeed, the
 * session would be durable, and the entitlement state that `authorize()` and
 * `runMetered()` trust would reset on every isolate recycle. That is why this
 * module exists: it refuses public hosting outright until both stores are
 * durable, rather than letting the deployment start and degrade quietly.
 *
 * These flags are code, not environment, on purpose. An operator cannot set a
 * variable to declare a store durable, and the guard fails closed if the
 * deployment shape needs a store that does not exist yet. Flip a flag only in
 * the change that lands and verifies the corresponding D1 adapter.
 */

export const DURABLE_TENANT_DIRECTORY = false;
export const DURABLE_EARNING_HISTORY = false;

export function assertDurableStoresForPublicHosting() {
  if (!DURABLE_TENANT_DIRECTORY) throw new Error("PRODUCTION_TENANT_STORE_NOT_DURABLE");
  if (!DURABLE_EARNING_HISTORY) throw new Error("PRODUCTION_EARNING_HISTORY_NOT_DURABLE");
}
