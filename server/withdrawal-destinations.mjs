import { ProviderError } from "./provider-http.mjs";

export const WITHDRAWAL_CAPABILITIES_ROUTE = "/api/withdrawals/capabilities";
export const WITHDRAWAL_DESTINATIONS_ROUTE = "/api/withdrawals/destinations";
export const WITHDRAWAL_DESTINATION_MAX_BYTES = 4096;
export const MAX_SAVED_DESTINATIONS = 20;

// No provider transport or mutation is accepted here. Today's official methods,
// address rules, quote/OTP and settlement contracts must first be verified.
export function createUnavailableWithdrawalProvider() {
  return Object.freeze({
    capabilities: () => ({ source: "unverified", state: "unsupported", reason: "PAYOUT_CONTRACT_UNVERIFIED", methods: [], quoteSupported: false, submitSupported: false }),
    validateDestination() { throw new ProviderError("PAYOUT_METHOD_UNVERIFIED", 503); },
  });
}

export function destinationScope(session) {
  const { tenantId, subjectId } = session ?? {};
  if (![tenantId, subjectId].every(value => typeof value === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(value))) throw new ProviderError("DESTINATION_OWNER_REQUIRED", 403);
  return Object.freeze({ tenantId, subjectId });
}

function exact(body, fields) {
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== fields.length || fields.some(field => !Object.hasOwn(body, field))) throw new ProviderError("DESTINATION_REQUEST_INVALID", 400);
}
function label(value) {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 60 || /[<>\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value)) throw new ProviderError("DESTINATION_LABEL_INVALID", 400);
  return value.trim();
}
export function parseDestinationCommand(body) {
  const common = ["action", "expectedRevision", "mutationId"];
  const extras = { "opt-in": ["consent"], add: ["label", "destination"], rename: ["destinationId", "label"] };
  if (!Object.hasOwn(extras, body?.action)) throw new ProviderError("DESTINATION_REQUEST_INVALID", 400);
  exact(body, [...common, ...extras[body.action]]);
  if (!Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0 || typeof body.mutationId !== "string" || !/^[A-Za-z0-9_-]{8,128}$/.test(body.mutationId)) throw new ProviderError("DESTINATION_REQUEST_INVALID", 400);
  const result = { action: body.action, expectedRevision: body.expectedRevision, mutationId: body.mutationId };
  if (body.action === "opt-in") {
    if (body.consent !== true) throw new ProviderError("DESTINATION_OPT_IN_REQUIRED", 400);
    result.consent = true;
  } else {
    result.label = label(body.label);
    if (body.action === "rename") {
      if (typeof body.destinationId !== "string" || !/^[a-f0-9-]{36}$/.test(body.destinationId)) throw new ProviderError("DESTINATION_REQUEST_INVALID", 400);
      result.destinationId = body.destinationId;
    } else {
      exact(body.destination, ["methodId", "asset", "network", "address", "memo"]);
      if (!["methodId", "asset", "network", "address"].every(field => typeof body.destination[field] === "string" && body.destination[field].length > 0 && body.destination[field].length <= 512 && !/[\s\u0000-\u001f\u007f]/.test(body.destination[field]))
        || !(body.destination.memo === null || typeof body.destination.memo === "string" && body.destination.memo.length <= 128 && !/[\u0000-\u001f\u007f]/.test(body.destination.memo))) throw new ProviderError("DESTINATION_PUBLIC_ADDRESS_INVALID", 400);
      result.destination = { ...body.destination };
    }
  }
  return result;
}

export const emptyDestinationBook = () => ({ revision: 0, optedIn: false, entries: [], updatedAt: null, lastCommand: null });
export const destinationBookView = book => ({ revision: book.revision, optedIn: book.optedIn, entries: structuredClone(book.entries), updatedAt: book.updatedAt });
const identity = destination => JSON.stringify([destination.methodId, destination.asset, destination.network, destination.address, destination.memo]);

// Executed against the fresh, scoped record inside the store's revision guard.
export function applyDestinationCommand(book, command, now = Date.now) {
  const fingerprint = JSON.stringify(command);
  if (book.lastCommand?.mutationId === command.mutationId) {
    if (book.lastCommand.fingerprint !== fingerprint) throw new ProviderError("DESTINATION_MUTATION_REUSED", 409);
    return book;
  }
  if (book.revision !== command.expectedRevision) throw new ProviderError("DESTINATION_REVISION_CONFLICT", 409);
  const next = structuredClone(book);
  if (command.action === "opt-in") next.optedIn = true;
  else {
    if (!book.optedIn) throw new ProviderError("DESTINATION_OPT_IN_REQUIRED", 409);
    if (command.action === "add") {
      if (book.entries.length >= MAX_SAVED_DESTINATIONS) throw new ProviderError("DESTINATION_CAPACITY", 409);
      if (book.entries.some(entry => identity(entry.destination) === identity(command.destination))) throw new ProviderError("DESTINATION_ALREADY_SAVED", 409);
      next.entries.push({ id: crypto.randomUUID(), label: command.label, destination: command.destination });
    } else {
      const entry = next.entries.find(entry => entry.id === command.destinationId);
      if (!entry) throw new ProviderError("DESTINATION_NOT_FOUND", 404);
      entry.label = command.label; // Destination identity cannot be changed by rename.
    }
  }
  next.revision++;
  next.updatedAt = new Date(now()).toISOString();
  next.lastCommand = { mutationId: command.mutationId, fingerprint };
  return next;
}

export function createWithdrawalDestinations({ sessions, store = null, provider = createUnavailableWithdrawalProvider() }) {
  async function current(context, session) {
    if (await sessions.requireSession(context) !== session) throw new ProviderError("SIGN_IN_REQUIRED", 401);
  }
  return {
    async capabilities(context) {
      const session = await sessions.requireSession(context);
      const data = provider.capabilities();
      await current(context, session);
      // Even a synthetic read adapter cannot authorize a financial mutation.
      return { ...data, quoteSupported: false, submitSupported: false };
    },
    async run(context, body) {
      const session = await sessions.requireSession(context);
      const scope = destinationScope(session);
      if (!store) throw new ProviderError("DESTINATION_STORAGE_UNAVAILABLE", 503);
      let book;
      if (body === undefined) book = await store.load(scope);
      else {
        const command = parseDestinationCommand(body);
        if (command.action === "add") {
          // The read adapter must validate the exact asset/network/memo tuple.
          // No generic length check is represented as public-address validation.
          const valid = provider.validateDestination(command.destination);
          if (valid !== true) throw new ProviderError("DESTINATION_PUBLIC_ADDRESS_INVALID", 400);
        }
        await current(context, session);
        const ticket = store.stage(scope, command, () => current(context, session));
        await store.flush();
        if (ticket.error) throw ticket.error;
        if (!ticket.result) throw new ProviderError("DESTINATION_SAVE_UNCONFIRMED", 503);
        book = ticket.result;
      }
      await current(context, session);
      return destinationBookView(book);
    },
  };
}
