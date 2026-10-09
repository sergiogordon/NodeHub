import { ProviderError } from './provider-http.mjs';

// The generic provider transport logs network causes for operational debugging.
// This credential boundary replaces raw network errors before that logger runs.
export function ownerBetaSafeFetch(fetchImpl = fetch) {
  return async (...args) => {
    try { return await fetchImpl(...args); }
    catch (error) { throw new ProviderError(['TimeoutError', 'AbortError'].includes(error?.name) ? 'PROVIDER_TIMEOUT' : 'PROVIDER_NETWORK_ERROR', error?.name === 'TimeoutError' ? 504 : 502); }
  };
}
