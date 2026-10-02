type Selection = { identity: string; licenseId: string; conversationRef: string; latestMessageId: string | null };
type AttemptStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const PREFIX = "nodehub.support.pending.v1:";
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

/** Persist only an opaque scope hash and random request key, never message text
 * or credentials. An uncertain request keeps its key until a terminal result. */
export function createSupportRunAttempts(storage: () => AttemptStorage | null = () => {
  try { return window.sessionStorage; } catch { return null; }
}, randomKey: () => string = () => crypto.randomUUID()) {
  const memory = new Map<string, string>();
  const scope = async (selection: Selection) => {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([selection.identity, selection.licenseId, selection.conversationRef, selection.latestMessageId]))));
    return PREFIX + Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
  };
  return {
    async reserve(selection: Selection) {
      const id = await scope(selection);
      let saved = memory.get(id);
      try { saved ??= storage()?.getItem(id) ?? undefined; } catch { /* bounded memory fallback */ }
      if (saved && UUID.test(saved)) { memory.set(id, saved); return saved; }
      if (memory.size >= 100) throw new Error("SUPPORT_RUN_RECOVERY_LIMIT");
      const key = randomKey(); memory.set(id, key);
      try { storage()?.setItem(id, key); } catch { /* navigation recovery still works in memory */ }
      return key;
    },
    async complete(selection: Selection, key: string) {
      const id = await scope(selection);
      if (memory.get(id) === key) memory.delete(id);
      try { if (storage()?.getItem(id) === key) storage()?.removeItem(id); } catch { /* no new request is started */ }
    },
  };
}

export const supportRunAttempts = createSupportRunAttempts();
