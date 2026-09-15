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
 */
export function assertSessionStore(store) {
  if (!store || !(store.challenges instanceof Map) || !(store.sessions instanceof Map) || typeof store.persist !== "function") {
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
