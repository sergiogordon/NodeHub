// The site attests only durable requests that passed its existing intake gates.
// Origin headers and caller-chosen emails/keys are never relay authentication.
export const CCV_ADMISSION_ORIGIN = 'https://unetwork.crowncapitalventures.us';
export const CCV_ADMISSION_URL = `${CCV_ADMISSION_ORIGIN}/api/public/nodehub-admission`;
// Revoke uses the same callback model: the site's admin records a short-lived
// revoke intent, and NodeHub asks the site to confirm it. Nothing the caller
// presents to NodeHub authorizes the revoke on its own.
export const CCV_REVOCATION_URL = `${CCV_ADMISSION_ORIGIN}/api/public/nodehub-revocation`;
export const requiresCCVAdmission = config => Array.isArray(config?.allowedOrigins) && config.allowedOrigins.includes(CCV_ADMISSION_ORIGIN);

const TOKEN_HASH = /^[a-f0-9]{64}$/;
const CCV_REQUEST_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * One pinned, bounded, fail-closed proof request. Only HTTP 200 with a JSON body
 * of at most 1 KiB, received within 5 seconds and without following a redirect,
 * can be accepted, and only when `accept(proof)` says so. Every other outcome,
 * including a malformed key that never dispatches, is `false`.
 */
async function requestCCVProof(url, { requestKey, email, tokenHash, secondaryTokenHash }, accept, fetchImpl, returnAccepted = false) {
  if (!CCV_REQUEST_KEY.test(requestKey ?? '')
    || typeof email !== 'string' || email.length > 320 || !TOKEN_HASH.test(tokenHash ?? '')
    || (secondaryTokenHash != null && !TOKEN_HASH.test(secondaryTokenHash))) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetchImpl(url, { method: 'POST', headers: { 'content-type':'application/json', accept:'application/json' },
      body: JSON.stringify({ requestKey, email }), redirect:'manual', credentials:'omit', cache:'no-store', signal:controller.signal });
    if (response.status !== 200 || !response.body) return false;
    const reader = response.body.getReader();
    let text = '', size = 0;
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 1024) { await reader.cancel(); return false; }
        text += decoder.decode(value, { stream:true });
      }
    } finally { reader.releaseLock(); }
    const proof = JSON.parse(text + decoder.decode());
    if (proof?.widgetTokenHash !== tokenHash
      && (secondaryTokenHash == null || proof?.widgetTokenHash !== secondaryTokenHash)) return false;
    const accepted = accept(proof);
    return returnAccepted ? accepted : accepted === true;
  } catch { return false; }
  finally { clearTimeout(timer); controller.abort(); }
}

export async function verifyCCVAdmission(demand, fetchImpl = globalThis.fetch) {
  return requestCCVProof(CCV_ADMISSION_URL, demand ?? {},
    proof => proof?.version === 1 && proof?.admitted === true, fetchImpl);
}

/** A lead ID is trusted only when the pinned CCV admission response attests it. */
export async function verifyCCVAdmissionWithLead(demand, fetchImpl = globalThis.fetch) {
  return requestCCVProof(CCV_ADMISSION_URL, demand ?? {}, proof => {
    if (proof?.version !== 1 || proof?.admitted !== true) return false;
    const leadId = typeof proof.leadId === "string" && CCV_REQUEST_KEY.test(proof.leadId) ? proof.leadId.toLowerCase() : null;
    return { admitted: true, leadId };
  }, fetchImpl, true);
}

/**
 * The revoke attestation. The body must be exactly
 * `{"version":1,"revoked":true,"widgetTokenHash":<one configured widget hash>}`: an extra
 * key, a `revoked` that is not literally `true`, or another widget's hash is a
 * refusal, so a site answer that was not written for this contract cannot be
 * read as consent to end a lease.
 */
export async function verifyCCVRevocation(demand, fetchImpl = globalThis.fetch) {
  return requestCCVProof(CCV_REVOCATION_URL, demand ?? {}, proof => proof !== null && typeof proof === 'object' && !Array.isArray(proof)
    && Object.keys(proof).length === 3 && proof.version === 1 && proof.revoked === true, fetchImpl);
}
