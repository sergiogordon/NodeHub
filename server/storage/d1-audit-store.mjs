/**
 * D1-backed audit trail.
 *
 * Contract: see `./contract.mjs`. This adapter is append-only, and that is what
 * makes it different from the session and tenant stores in two ways that are
 * deliberate:
 *
 *   hydrate() is a no-op. There is no working set to load, because nothing on the
 *   request path reads the trail — it exists so an operator can query it. It also
 *   issues **no** SQL on purpose: a request must not pay a D1 round trip for
 *   observability no handler consults. The method exists so the storage registry
 *   can treat every durable adapter identically.
 *
 *   flush() never throws. The contract's rule for the other adapters — fail the
 *   request if a write did not land — exists because their state is what the
 *   response claims. An audit row is not: letting a full or unavailable
 *   `audit_events` table turn a successful sign-in into a 500 would make
 *   observability an availability dependency, which is exactly backwards. So a
 *   failed delivery is counted, logged as one structured line, and the events are
 *   put back for the next request to retry — bounded by `MAX_PENDING_EVENTS`, and
 *   dropping (also counted) rather than growing without limit if the table stays
 *   unavailable.
 *
 * The row shape is not decided here: `record()` normalizes through
 * `../audit-log.mjs`, the same rules the boundary applies, so a value handed
 * straight to this adapter still cannot carry a token, a signature, a key, a full
 * wallet address or a request body into the table. Nothing in an audit row is
 * encrypted because nothing in it is secret by construction — the session
 * adapter is the one with something to protect.
 */
import { normalizeAuditEvent } from "../audit-log.mjs";

/**
 * How many events may wait for a write before `record()` refuses. The queue is
 * drained on every request, so this is only reachable while D1 is unavailable.
 */
const MAX_PENDING_EVENTS = 1024;
const STATEMENTS_PER_BATCH = 100;

const INSERT_EVENT = `INSERT INTO audit_events (id, account_id, event_type, metadata, created_at) VALUES (?, ?, ?, ?, ?)`;

function nowIso(now) {
  const timestamp = now();
  if (!Number.isFinite(timestamp)) throw new Error("AUDIT_STORE_TIME_INVALID");
  return new Date(timestamp).toISOString();
}

function chunksOf(values, size) {
  const chunks = [];
  for (let index = 0; index < values.length; index += size) chunks.push(values.slice(index, index + size));
  return chunks;
}

/**
 * `storageKey` is accepted for wiring symmetry with the other D1 adapters and is
 * deliberately unused: unlike a session row, an audit row has nothing to
 * encrypt. The parameter is validated by the caller that supplies it (the Worker
 * Secret check in `server/bff.mjs`), so a deployment cannot start without one.
 */
export function createD1AuditStore({ db, now = Date.now } = {}) {
  if (!db || typeof db !== "object" || typeof db.prepare !== "function" || typeof db.batch !== "function") throw new Error("AUDIT_STORE_CONFIG_INVALID");
  const pendingEvents = [];
  let written = 0;
  let dropped = 0;
  let failures = 0;

  function record(candidate) {
    // Throws only for a caller bug — an unknown event type or metadata that
    // cannot be normalized. The audit boundary catches that and counts it.
    const event = normalizeAuditEvent(candidate);
    if (pendingEvents.length >= MAX_PENDING_EVENTS) throw new Error("AUDIT_STORE_CAPACITY_EXCEEDED");
    pendingEvents.push({
      id: globalThis.crypto.randomUUID(),
      accountId: event.accountId,
      eventType: event.eventType,
      metadata: JSON.stringify(event.metadata),
      createdAt: nowIso(now),
    });
    return event;
  }

  /**
   * Put a failed batch back in front of whatever arrived while it was in flight,
   * keeping the newest `MAX_PENDING_EVENTS` and counting the rest as dropped. A
   * permanent failure (a missing table, a rejected row) therefore retries at a
   * rate the next request pays for only up to a fixed bound, rather than growing
   * the queue until the isolate dies.
   */
  function requeue(batch, error) {
    failures += 1;
    let next = [...batch, ...pendingEvents];
    if (next.length > MAX_PENDING_EVENTS) {
      const lost = next.length - MAX_PENDING_EVENTS;
      next = next.slice(lost);
      dropped += lost;
    }
    pendingEvents.length = 0;
    pendingEvents.push(...next);
    console.error(JSON.stringify({
      event: "audit_delivery_failed",
      code: error?.code ?? error?.message ?? "AUDIT_DELIVERY_FAILED",
      requeued: next.length,
      dropped: dropped,
    }));
  }

  /**
   * The batch is snapshotted and the queue cleared before the write, so an event
   * recorded while this write is suspended belongs to a later drain instead of
   * being discarded with this one.
   */
  async function flush() {
    if (pendingEvents.length === 0) return;
    const batch = pendingEvents.splice(0, pendingEvents.length);
    try {
      for (const group of chunksOf(batch, STATEMENTS_PER_BATCH)) {
        await db.batch(group.map(row => db.prepare(INSERT_EVENT).bind(row.id, row.accountId, row.eventType, row.metadata, row.createdAt)));
      }
      written += batch.length;
    } catch (error) {
      requeue(batch, error);
    }
  }

  /** Nothing to load, and deliberately no read: see the module comment. */
  async function hydrate() {}

  return Object.freeze({
    record,
    hydrate,
    flush,
    pending: () => pendingEvents.length,
    stats: () => ({ written, dropped, failures }),
  });
}

export { MAX_PENDING_EVENTS };
