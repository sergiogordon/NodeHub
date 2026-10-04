import { ProviderError } from "../provider-http.mjs";
import { applyDestinationCommand, destinationScope, emptyDestinationBook, MAX_SAVED_DESTINATIONS } from "../withdrawal-destinations.mjs";
import { deriveStorageKey, openString, parseStorageKey, sealString } from "./cloudflare-crypto.mjs";

const scopeKey = scope => JSON.stringify([scope.tenantId, scope.subjectId]);
const aad = (scope, revision) => JSON.stringify(["nodehub.withdrawal-destinations.v1", scope.tenantId, scope.subjectId, revision]);

// Only ciphertext crosses this persistence interface. load() is always scoped
// and fresh; compareAndSwap() is atomic, including the first insert.
export function createEncryptedDestinationStore({ repository, storageKey, now = Date.now }) {
  const key = deriveStorageKey(parseStorageKey(storageKey), "withdrawal-destinations");
  const pending = [];
  let tail = Promise.resolve();
  async function load(scope) {
    destinationScope(scope);
    const row = await repository.read(scope);
    if (!row) return emptyDestinationBook();
    if (!Number.isSafeInteger(row.revision) || row.revision < 1) throw new ProviderError("DESTINATION_STORAGE_INVALID", 503);
    try {
      const book = JSON.parse(await openString(await key, row.envelope, aad(scope, row.revision)));
      if (book.revision !== row.revision || typeof book.optedIn !== "boolean" || !Array.isArray(book.entries) || book.entries.length > MAX_SAVED_DESTINATIONS) throw new Error();
      return book;
    } catch { throw new ProviderError("DESTINATION_STORAGE_INVALID", 503); }
  }
  async function commit({ scope, command, authorize, ticket }) {
    try {
      await authorize();
      const current = await load(scope);
      const next = applyDestinationCommand(current, command, now);
      if (next === current) { ticket.result = current; return; }
      const envelope = await sealString(await key, JSON.stringify(next), aad(scope, next.revision));
      await authorize();
      if (!await repository.compareAndSwap(scope, current.revision, { revision: next.revision, envelope })) {
        const winner = await load(scope);
        // Same-command retry after an ambiguous response is allowed. Other
        // writers never overwrite a newer book or silently report success.
        if (applyDestinationCommand(winner, command, now) !== winner) throw new ProviderError("DESTINATION_REVISION_CONFLICT", 409);
        ticket.result = winner;
      } else ticket.result = next;
    } catch (error) {
      ticket.error = error instanceof ProviderError ? error : new ProviderError("DESTINATION_SAVE_UNCONFIRMED", 503);
    }
  }
  return {
    async hydrate() {},
    load,
    stage(scope, command, authorize) {
      destinationScope(scope);
      if (typeof authorize !== "function") throw new ProviderError("DESTINATION_OWNER_REQUIRED", 403);
      const ticket = {};
      pending.push({ scope: { ...scope }, command: structuredClone(command), authorize, ticket });
      return ticket;
    },
    flush() {
      const batch = pending.splice(0);
      tail = tail.catch(() => {}).then(async () => { for (const operation of batch) await commit(operation); });
      return tail;
    },
  };
}

// Explicit local fixture adapter; never wired as a production fallback.
export function createMemoryDestinationRepository() {
  const rows = new Map();
  return {
    async read(scope) { return structuredClone(rows.get(scopeKey(scope)) ?? null); },
    async compareAndSwap(scope, revision, row) {
      if ((rows.get(scopeKey(scope))?.revision ?? 0) !== revision) return false;
      rows.set(scopeKey(scope), structuredClone(row)); return true;
    },
  };
}

// Deliberately not activated by the BFF. Requires a separately reviewed schema
// migration and release. D1 prepared bindings keep selectors out of SQL text.
export function createD1DestinationRepository({ db }) {
  return {
    async read(scope) {
      return db.prepare("SELECT revision, envelope FROM withdrawal_destination_books WHERE tenant_id = ? AND subject_id = ?").bind(scope.tenantId, scope.subjectId).first();
    },
    async compareAndSwap(scope, revision, row) {
      const result = revision === 0
        ? await db.prepare("INSERT INTO withdrawal_destination_books (tenant_id, subject_id, revision, envelope) VALUES (?, ?, ?, ?) ON CONFLICT(tenant_id, subject_id) DO NOTHING").bind(scope.tenantId, scope.subjectId, row.revision, row.envelope).run()
        : await db.prepare("UPDATE withdrawal_destination_books SET revision = ?, envelope = ? WHERE tenant_id = ? AND subject_id = ? AND revision = ?").bind(row.revision, row.envelope, scope.tenantId, scope.subjectId, revision).run();
      if (result.success !== true || !Number.isInteger(result.meta?.changes)) throw new ProviderError("DESTINATION_SAVE_UNCONFIRMED", 503);
      return result.meta.changes === 1;
    },
  };
}
