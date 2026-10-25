// The site attests only durable requests that passed its existing intake gates.
// Origin headers and caller-chosen emails/keys are never relay authentication.
export const CCV_ADMISSION_ORIGIN = 'https://unetwork.crowncapitalventures.us';
export const CCV_ADMISSION_URL = `${CCV_ADMISSION_ORIGIN}/api/public/nodehub-admission`;
export const requiresCCVAdmission = config => Array.isArray(config?.allowedOrigins) && config.allowedOrigins.includes(CCV_ADMISSION_ORIGIN);

export async function verifyCCVAdmission({ requestKey, email, tokenHash }, fetchImpl = globalThis.fetch) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestKey ?? '')
    || typeof email !== 'string' || email.length > 320 || !/^[a-f0-9]{64}$/.test(tokenHash ?? '')) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetchImpl(CCV_ADMISSION_URL, { method: 'POST', headers: { 'content-type':'application/json', accept:'application/json' },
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
    return proof?.version === 1 && proof?.admitted === true && proof?.widgetTokenHash === tokenHash;
  } catch { return false; }
  finally { clearTimeout(timer); controller.abort(); }
}
