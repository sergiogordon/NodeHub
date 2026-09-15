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

/**
 * Both stores are now D1-backed, so this flag set is what makes the
 * `cloudflare-workers` deployment shape legal. It is flipped in the change that
 * landed and verified the two adapters
 * (`server/storage/d1-tenant-store.mjs`, `d1-earning-history-store.mjs`), which
 * is exactly the rule this module documents.
 */
export const DURABLE_TENANT_DIRECTORY = true;
export const DURABLE_EARNING_HISTORY = true;

/**
 * `tenant` and `earning` can only ever deny, and by default deny nothing: the
 * declared constants are ANDed in, so no caller can make a store durable that
 * the code above says is not, and passing `true` for such a store still throws.
 * They exist so a test can drive the gate, and the deployment check that calls
 * it, the way a pulled adapter would: a gate that is only exported cannot be
 * shown to sit on the acceptance path at all.
 */
export function assertDurableStoresForPublicHosting({ tenant = true, earning = true } = {}) {
  if (!DURABLE_TENANT_DIRECTORY || !tenant) throw new Error("PRODUCTION_TENANT_STORE_NOT_DURABLE");
  if (!DURABLE_EARNING_HISTORY || !earning) throw new Error("PRODUCTION_EARNING_HISTORY_NOT_DURABLE");
}
