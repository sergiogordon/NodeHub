import { defaultLayouts, validateLayouts, MAX_LAYOUT_BYTES } from "../src/lib/dashboard-schema.mjs";
import { ProviderError } from "./provider-http.mjs";

export const DASHBOARD_LAYOUTS_ROUTE = "/api/dashboard-layouts";
export { MAX_LAYOUT_BYTES };
export function parseLayoutCommand(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)
    || Object.keys(body).some(key => !["expectedRevision", "mutationId", "config"].includes(key))
    || !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0
    || typeof body.mutationId !== "string" || !/^[A-Za-z0-9_-]{8,128}$/.test(body.mutationId)) throw new ProviderError("DASHBOARD_CONFIG_INVALID", 400);
  try {
    const config = validateLayouts(body.config);
    if (new TextEncoder().encode(JSON.stringify(config)).length > MAX_LAYOUT_BYTES) throw new Error();
    return { expectedRevision: body.expectedRevision, mutationId: body.mutationId, config };
  } catch { throw new ProviderError("DASHBOARD_CONFIG_INVALID", 400); }
}
export const emptyLayoutRecord = () => ({ revision: 0, config: defaultLayouts(), updatedAt: null, mutationId: null });
export function assertLayoutRevision(current, command) {
  if (current.mutationId === command.mutationId) {
    if (JSON.stringify(current.config) !== JSON.stringify(command.config)) throw new ProviderError("DASHBOARD_MUTATION_REUSED", 409);
    return true;
  }
  if (current.revision !== command.expectedRevision) throw new ProviderError("DASHBOARD_LAYOUT_CONFLICT", 409);
  return false;
}
// Node development follows the other preference stores' process lifetime.
// Production Workers always supply the durable D1 store.
export function createDashboardLayoutStore() {
  const records = new Map();
  return {
    async hydrate() {},
    async flush() {},
    async load(accountId) { return structuredClone(records.get(accountId) ?? emptyLayoutRecord()); },
    stage(accountId, command) {
      const ticket = {};
      try {
        const current = records.get(accountId) ?? emptyLayoutRecord();
        if (assertLayoutRevision(current, command)) ticket.result = structuredClone(current);
        else {
          const next = { revision: current.revision + 1, config: structuredClone(command.config), mutationId: command.mutationId, updatedAt: new Date().toISOString() };
          records.set(accountId, next); ticket.result = structuredClone(next);
        }
      } catch (error) { ticket.error = error; }
      return ticket;
    },
  };
}
