import { ProviderError } from './provider-http.mjs';
const codeValid = code => typeof code === 'string' && /^[A-Z0-9_:-]{1,96}$/.test(code);

// Structured errors preserve safe code/status across workerd RPC. Never return
// raw Error objects, stacks, causes or thrown credential-bearing messages.
export async function ownerBetaRpcReply(operation) {
  try { return { ok: true, data: await operation() }; }
  catch (error) { return { ok: false, error: { code: codeValid(error?.code) ? error.code : 'OWNER_BETA_OPERATION_FAILED', status: Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : 503 } }; }
}
export async function ownerBetaRpcCall(binding, method, ...args) {
  if (typeof binding?.[method] !== 'function') throw new ProviderError('OWNER_BETA_NOT_CONNECTED', 503);
  let reply;
  try { reply = await binding[method](...args); }
  catch { throw new ProviderError('OWNER_BETA_RPC_UNAVAILABLE', 503); }
  if (reply?.ok === true && Object.keys(reply).length === 2 && Object.hasOwn(reply, 'data')) return reply.data;
  if (reply?.ok === false && Object.keys(reply).length === 2 && codeValid(reply.error?.code) && Number.isInteger(reply.error?.status) && reply.error.status >= 400 && reply.error.status <= 599 && Object.keys(reply.error).length === 2) throw new ProviderError(reply.error.code, reply.error.status);
  throw new ProviderError('OWNER_BETA_RPC_INVALID', 502);
}
