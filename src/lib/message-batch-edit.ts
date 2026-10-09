/** Exact native-run scope. Null means absent; an empty string is a saved edit. */
const key = (identity: string, runId: string) => `nodehub.message.batch-edit.v1:${encodeURIComponent(identity)}:${encodeURIComponent(runId)}`;
export function readMessageBatchEdit(identity: string, runId: string): string | null {
  try {
    const value = window.localStorage.getItem(key(identity, runId));
    if (value === null) return null;
    const text: unknown = JSON.parse(value);
    return typeof text === 'string' && text.length <= 5000 ? text : null;
  } catch { return null; }
}
export function writeMessageBatchEdit(identity: string, runId: string, text: string) {
  try { if (text.length <= 5000) window.localStorage.setItem(key(identity, runId), JSON.stringify(text)); } catch { /* durable autosave remains available */ }
}
export function clearMessageBatchEdit(identity: string, runId: string) {
  try { window.localStorage.removeItem(key(identity, runId)); } catch { /* the native verified receipt still prevents reuse */ }
}
