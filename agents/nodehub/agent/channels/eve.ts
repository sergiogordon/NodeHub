import { localDev } from "eve/channels/auth";
import { eveChannel } from "eve/channels/eve";
import { nodehubGateway } from "../lib/identity.ts";

// localDev() only ever accepts a developer's own `eve dev` server; it lets
// `eve eval` run. NodeHub refuses its identity, so it can reach no owner's data.
const authenticateLocal = localDev();
export default eveChannel({
  auth: [nodehubGateway, async (request: Request) => {
    const caller = await authenticateLocal(request);
    return caller ? { ...caller, allowToolStubs: true } : null;
  }],
  uploadPolicy: { maxBytes: 1, allowedMediaTypes: [] },
  onMessage(ctx) {
    const caller = ctx.eve.caller;
    const auth = caller ?? null;
    const page = ctx.eve.clientContext;
    if (page && typeof page === "object" && !Array.isArray(page)) {
      const { page: name, licenseId } = page as { page?: unknown; licenseId?: unknown };
      const parts = [typeof name === "string" ? `The owner is on the ${name} page of NodeHub.` : null, typeof licenseId === "string" ? `The license open on that page is ${licenseId}.` : null].filter(part => part !== null);
      return { auth, clientContext: parts };
    }
    return { auth, clientContext: [] };
  },
});
