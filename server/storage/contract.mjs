/**
 * Storage contract shared by every NodeHub persistence adapter.
 *
 * The application layer (the BFF, the wallet-session broker, the tenant
 * directory, and live data) was written against synchronous in-process stores.
 * A migrated database cannot be synchronous, so the contract keeps the existing
 * synchronous read/mutate surface and adds two lifecycle calls that the request
 * boundary owns:
 *
 *   hydrate()  load the working set before the first read
 *   flush()    await every queued durable write, and fail the request if any
 *              write did not land
 *
 * Both are optional. The in-memory and encrypted-file adapters implement
 * neither, because their writes already complete synchronously inside
 * `persist()`. A database adapter implements both, and the request boundary
 * awaits them around the handler so a response is never returned before its
 * state change is durable.
 *
 * One method is optional, and only a durable adapter needs it:
 *
 *   revokeChallenge(handle)   the application says this challenge handle is gone
 *                             even though this store never held the row
 *
 * `challenges.delete()` is the application saying a record is gone, and for the
 * in-memory and file adapters that is already exact: `persist()` writes the whole
 * state. A database adapter computes its delta against the records it has seen,
 * so a handle it never loaded is not in that delta, and replacing a cookie-bound
 * challenge — which is normally issued by another isolate — would leave the
 * replaced row behind. `revokeChallenge()` queues that deletion unconditionally;
 * a store without the method keeps the old behaviour.
 *
 * `revokeChallenge(handle)` is synchronous, like every other mutation on this
 * interface. It records the revocation in the adapter's own working state and
 * returns; `flush()` is what owns making it durable, the same way
 * `challenges.delete()` owns no write of its own and the request boundary's
 * `flush()` owns it. It must not return a promise: the caller is a sign-in that
 * has already decided to replace the handle, and a store that needs I/O at that
 * moment belongs in `flush()` instead.
 *
 * A store that reports a durable write **must** have completed it by the time
 * `flush()` resolves. Reporting success early is a correctness bug, not a
 * performance trade-off: a Worker isolate can be recycled at any point after
 * the response is written.
 */

export const STORE_KIND_IN_MEMORY = "in-memory";
export const STORE_KIND_ENCRYPTED_FILE = "encrypted-file";
export const STORE_KIND_D1 = "d1";

/**
 * The session store is consumed through `store.challenges` and
 * `store.sessions`; both are keyed by the opaque cookie handle.
 *
 * `revokeChallenge` is optional, and is the one member that may be absent: a
 * store that implements it must implement it synchronously. A store that carries
 * something else under that name is a wiring error, not a store without it.
 * `isSessionActive(handle)` is an optional asynchronous durable revocation
 * check. Cached entries alone cannot attest that another isolate has not
 * deleted a session. The broker rechecks local identity/expiry after awaiting it.
 */
export function assertSessionStore(store) {
  if (!store || !(store.challenges instanceof Map) || !(store.sessions instanceof Map) || typeof store.persist !== "function") {
    throw new Error("WALLET_SESSION_STORE_INVALID");
  }
  if (store.revokeChallenge !== undefined && typeof store.revokeChallenge !== "function") {
    throw new Error("WALLET_SESSION_STORE_INVALID");
  }
  if (store.isSessionActive !== undefined && typeof store.isSessionActive !== "function") {
    throw new Error("WALLET_SESSION_STORE_INVALID");
  }
  return store;
}

export function assertTenantDirectory(directory) {
  if (!directory
    || typeof directory.ensureSession !== "function"
    || typeof directory.provisionForIdentity !== "function"
    || typeof directory.resolveSession !== "function"
    || typeof directory.publicSession !== "function"
    || typeof directory.authorize !== "function") {
    throw new Error("TENANT_DIRECTORY_INVALID");
  }
  return directory;
}

export function assertEarningHistoryStore(store) {
  if (!store || typeof store.record !== "function" || typeof store.read !== "function") {
    throw new Error("EARNING_SNAPSHOT_STORE_INVALID");
  }
  return store;
}

/**
 * Every durable adapter in the repository is registered here so the request
 * boundary can hydrate and flush the complete set without each handler knowing
 * which adapters are database-backed.
 */
export function createStorageRegistry(adapters = []) {
  const entries = adapters.filter(Boolean);
  let hydration = null;
  return Object.freeze({
    /**
     * Load every working set once per isolate. The memoized promise means
     * concurrent first requests share one read instead of racing.
     */
    hydrate() {
      if (!hydration) {
        const attempt = (async () => {
          for (const adapter of entries) if (typeof adapter.hydrate === "function") await adapter.hydrate();
        })();
        // A rejected memo must not poison the isolate for its lifetime: a
        // transient database fault has to be retryable by the next request.
        hydration = attempt.catch((error) => {
          hydration = null;
          throw error;
        });
      }
      return hydration;
    },
    /**
     * Await the durable writes queued by the handler that just ran. Resolves
     * immediately when no adapter has anything pending.
     */
    async flush() {
      for (const adapter of entries) if (typeof adapter.flush === "function") await adapter.flush();
    },
    adapters: Object.freeze([...entries]),
  });
}
