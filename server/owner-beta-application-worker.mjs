export { OwnerCommunityContext } from './broadcast-community-context-worker.mjs';
import { WorkerEntrypoint } from 'cloudflare:workers';
import worker from './cloudflare-worker.mjs';
import { ownerBetaRpcReply } from './owner-beta-rpc.mjs';
import { createOwnerBetaContext } from './owner-beta-context.mjs';
export class OwnerBetaContext extends WorkerEntrypoint {
  setTesting(credentials, canonicalOwner, body) { return ownerBetaRpcReply(() => createOwnerBetaContext({ env: this.env }).setTesting(credentials, canonicalOwner, body)); }
  scheduleStatus(credentials, canonicalOwner) { return ownerBetaRpcReply(() => createOwnerBetaContext({ env: this.env }).scheduleStatus(credentials, canonicalOwner)); }
  setSchedule(credentials, canonicalOwner, body) { return ownerBetaRpcReply(() => createOwnerBetaContext({ env: this.env }).setSchedule(credentials, canonicalOwner, body)); }
  tick(canonicalOwner, event) { return ownerBetaRpcReply(() => createOwnerBetaContext({ env: this.env }).tick(canonicalOwner, event)); }
  snapshot(credentials, canonicalOwner) { return ownerBetaRpcReply(() => createOwnerBetaContext({ env: this.env }).snapshot(credentials, canonicalOwner)); }
}
export default worker;
