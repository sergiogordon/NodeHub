import { WorkerEntrypoint } from 'cloudflare:workers';
import { createOwnerBetaOCRApi } from './owner-beta-ocr-api.mjs';
import { ownerBetaRpcReply } from './owner-beta-rpc.mjs';
// Integration exports this named entrypoint from the existing production main.
// There is deliberately no HTTP handler, cron, queue or deployment config here.
export class OwnerBetaOCR extends WorkerEntrypoint {
  profile(credentials) { return ownerBetaRpcReply(() => createOwnerBetaOCRApi({ env: this.env }).profile(credentials)); }
  authorize(credentials, consent) { return ownerBetaRpcReply(() => createOwnerBetaOCRApi({ env: this.env }).authorize(credentials, consent)); }
  extract(credentials, body) { return ownerBetaRpcReply(() => createOwnerBetaOCRApi({ env: this.env }).extract(credentials, body)); }
}
