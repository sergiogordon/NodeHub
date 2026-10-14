import { createAccountAcceptance } from "./owner-beta-ocr-account-acceptance.mjs";
import { createD1GoogleOCRStore } from "./storage/d1-google-ocr.mjs";
export const GOOGLE_OCR_TERMS = Object.freeze({
  provider: "google-cloud-vision",
  version: "google-vision-ocr-2026-10-05-v1",
  rateMicros: 1500,
  validUntil: "2026-11-05T00:00:00Z",
});
const fail = (code, status = 503) =>
  Object.assign(new Error(code), { code, status });
const positive = (n, max) => Number.isSafeInteger(n) && n > 0 && n <= max;
const b64 = (value) => Buffer.from(value).toString("base64url");
async function json(response, limit) {
  if (!response.ok) {
    await response.body?.cancel();
    throw fail("GOOGLE_OCR_FAILED");
  }
  const reader = response.body.getReader(),
    parts = [];
  let size = 0;
  try {
    for (;;) {
      const p = await reader.read();
      if (p.done) break;
      size += p.value.length;
      if (size > limit) throw fail("GOOGLE_OCR_RESPONSE_LIMIT");
      parts.push(p.value);
    }
  } finally {
    await reader.cancel();
  }
  return JSON.parse(Buffer.concat(parts).toString());
}
/** No credentials are created. A separately approved restricted service-account
 * secret may mint short-lived cloud-vision tokens; no user OAuth or bucket. */
export function createGoogleVision({
  env,
  fetchImpl = fetch,
  now = Date.now,
  sessionProof = () => { throw fail("SIGN_IN_REQUIRED", 401); },
  reservationStore,
  accountAcceptance,
  beforeProvider = async () => {},
} = {}) {
  const acceptance = accountAcceptance ?? createAccountAcceptance({ db: env.DB, now });
  const project = env.GOOGLE_VISION_PROJECT_ID;
  const store = reservationStore ?? (env.DB ? createD1GoogleOCRStore({ db: env.DB }) : null);
  let approvals = {};
  try {
    approvals = JSON.parse(env.GOOGLE_VISION_TENANT_APPROVALS ?? "{}");
  } catch {
    /* fail closed */
  }
  const limits = (session) => {
    const tenant = approvals[session.tenantId];
    if (
      env.SUPPORT_KNOWLEDGE_OCR_PROVIDER !== GOOGLE_OCR_TERMS.provider ||
      env.SUPPORT_GOOGLE_VISION_APPROVED !== "1" ||
      !store ||
      !/^[a-z][a-z0-9-]{4,61}[a-z0-9]$/.test(project ?? "") ||
      !tenant ||
      tenant.termsVersion !== GOOGLE_OCR_TERMS.version ||
      !positive(tenant.maxUnits, 10000) ||
      !positive(tenant.maxMicros, 15000000) ||
      !positive(Number(env.GOOGLE_VISION_GLOBAL_MAX_UNITS), 10000) ||
      !positive(Number(env.GOOGLE_VISION_GLOBAL_MAX_MICROS), 15000000) ||
      now() >= Date.parse(GOOGLE_OCR_TERMS.validUntil)
    )
      throw fail("GOOGLE_OCR_APPROVAL_REQUIRED", 403);
    return tenant;
  };
  const credential = () => {
    let value;
    try {
      value = JSON.parse(env.GOOGLE_VISION_SERVICE_ACCOUNT_JSON ?? "null");
    } catch {
      /* fail closed */
    }
    if (
      value?.type !== "service_account" ||
      value.project_id !== project ||
      !/^[^\s@]+@[^\s@]+\.iam\.gserviceaccount\.com$/.test(
        value.client_email ?? "",
      ) ||
      !value.private_key?.startsWith("-----BEGIN PRIVATE KEY-----")
    )
      throw fail("GOOGLE_OCR_CREDENTIAL_REQUIRED", 403);
    return value;
  };
  const profile = async (session) => {
    let approved = false,
      tenant;
    try {
      tenant = limits(session);
      credential();
      approved = true;
    } catch {
      /* metadata contains no secrets */
    }
    const usage = approved
      ? await store.usage(project, session.tenantId)
      : { units: 0, reservedMicros: 0 };
    let googleAccepted = false;
    try { await acceptance.requireGoogle(session); googleAccepted = true; } catch { /* fail closed without hiding local imports */ }
    return {
      googleAccepted,
      provider: GOOGLE_OCR_TERMS.provider,
      termsVersion: GOOGLE_OCR_TERMS.version,
      configurationId: approved
        ? `${project}:${credential().private_key_id ?? credential().client_email}:${env.GOOGLE_VISION_GLOBAL_MAX_UNITS}:${env.GOOGLE_VISION_GLOBAL_MAX_MICROS}:${tenant.maxUnits}:${tenant.maxMicros}`
        : null,
      project: approved ? project : null,
      approved,
      maxUnits: tenant?.maxUnits ?? 0,
      maxMicros: tenant?.maxMicros ?? 0,
      usedUnits: usage.units,
      reservedMicros: usage.reservedMicros,
      unitMicros: GOOGLE_OCR_TERMS.rateMicros,
    };
  };
  const authorize = async (session, consent) => {
    const tenant = limits(session);
    credential();
    if (
      consent?.ocrProvider !== GOOGLE_OCR_TERMS.provider ||
      consent.ocrTermsVersion !== GOOGLE_OCR_TERMS.version ||
      consent.ocrConfigurationId !== (await profile(session)).configurationId
    )
      throw fail("GOOGLE_OCR_CONSENT_REQUIRED", 403);
    return { ...tenant, acceptance: await acceptance.requireGoogle(session) };
  };
  const token = async (signal) => {
    const c = credential(),
      seconds = Math.floor(now() / 1000);
    const unsigned =
      b64(JSON.stringify({ alg: "RS256", typ: "JWT" })) +
      "." +
      b64(
        JSON.stringify({
          iss: c.client_email,
          scope: "https://www.googleapis.com/auth/cloud-vision",
          aud: "https://oauth2.googleapis.com/token",
          iat: seconds,
          exp: seconds + 300,
        }),
      );
    const der = Buffer.from(
      c.private_key.replace(/-----[^-]+-----|\s/g, ""),
      "base64",
    );
    const key = await crypto.subtle.importKey(
      "pkcs8",
      der,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      key,
      new TextEncoder().encode(unsigned),
    );
    const value = await json(
      await fetchImpl("https://oauth2.googleapis.com/token", {
        method: "POST",
        redirect: "manual",
        signal,
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion: unsigned + "." + b64(signature),
        }).toString(),
      }),
      12000,
    );
    if (
      typeof value.access_token !== "string" ||
      value.token_type !== "Bearer" ||
      !positive(value.expires_in, 3600)
    )
      throw fail("GOOGLE_OCR_FAILED");
    return value.access_token;
  };
  const extract = async ({
    session,
    image,
    mime,
    pageCount,
    signal,
    assertSession = () => {},
    onDispatch = async () => {},
    consent,
    attemptId,
    guide = false,
  }) => {
    const tenant = await authorize(session, consent),
      units = mime === "application/pdf" ? pageCount : 1;
    if (
      !["image/png", "image/jpeg", "application/pdf"].includes(mime) ||
      !positive(units, 5) ||
      typeof image !== "string" ||
      image.length > 2796204 ||
      !/^[-a-zA-Z0-9_:]{8,150}$/.test(attemptId ?? "")
    )
      throw fail("GOOGLE_OCR_INPUT_INVALID", 400);
    await assertSession();
    await store.reserve({
      project,
      digest: Buffer.from(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(image)),
      ).toString("hex"),
      tenant: session.tenantId,
      attempt: attemptId,
      units,
      rateMicros: GOOGLE_OCR_TERMS.rateMicros,
      globalUnits: Number(env.GOOGLE_VISION_GLOBAL_MAX_UNITS),
      globalMicros: Number(env.GOOGLE_VISION_GLOBAL_MAX_MICROS),
      tenantUnits: tenant.maxUnits,
      tenantMicros: tenant.maxMicros,
    });
    const bearer = await token(signal);
    await assertSession();
    const approval = await authorize(session, consent);
    await onDispatch();
    const guard = await assertSession();
    await store.dispatch(
      project,
      session.tenantId,
      attemptId,
      {
        guide,
        id: guard?.id,
        revision: guard?.revision,
        acceptance: approval.acceptance,
        sessionId: sessionProof(session).id,
      },
      {
        globalUnits: Number(env.GOOGLE_VISION_GLOBAL_MAX_UNITS),
        globalMicros: Number(env.GOOGLE_VISION_GLOBAL_MAX_MICROS),
        tenantUnits: tenant.maxUnits,
        tenantMicros: tenant.maxMicros,
      },
    );
    const pdf = mime === "application/pdf",
      request = pdf
        ? {
            inputConfig: { content: image, mimeType: mime },
            pages: Array.from({ length: units }, (_, i) => i + 1),
            features: [{ type: "DOCUMENT_TEXT_DETECTION" }],
          }
        : {
            image: { content: image },
            features: [{ type: "DOCUMENT_TEXT_DETECTION" }],
          };
    if (signal?.aborted) throw fail("GOOGLE_OCR_CANCELLED", 409);
    await beforeProvider({ guard, acceptance: approval.acceptance, attemptId });
    const value = await json(
      await fetchImpl(
        `https://vision.googleapis.com/v1/${pdf ? "files" : "images"}:annotate`,
        {
          method: "POST",
          redirect: "manual",
          signal,
          headers: {
            authorization: `Bearer ${bearer}`,
            "x-goog-user-project": project,
            "content-type": "application/json",
          },
          body: JSON.stringify({ requests: [request] }),
        },
      ),
      1048576,
    );
    await assertSession();
    await authorize(session, consent);
    const envelope = value.responses;
    const responses = pdf ? envelope?.[0]?.responses : envelope;
    if (
      !Array.isArray(envelope) ||
      envelope.length !== 1 ||
      envelope[0]?.error ||
      !Array.isArray(responses) ||
      responses.length !== units
    )
      throw fail("GOOGLE_OCR_COVERAGE_INCOMPLETE");
    const pages = responses.map((p, i) => {
      if (p.error || (pdf && p.context?.pageNumber !== i + 1))
        throw fail("GOOGLE_OCR_COVERAGE_INCOMPLETE");
      const text = p.fullTextAnnotation?.text ?? "";
      if (
        typeof text !== "string" ||
        text.length > 20000 ||
        /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)
      )
        throw fail("GOOGLE_OCR_TEXT_LIMIT");
      // Always require owner verification; confidence is not policy authority.
      return { page: i + 1, text, uncertain: true };
    });
    const text = pdf
      ? pages
          .map(
            (p) =>
              `Page ${p.page}: ${p.text || "[No readable text; review original]"}`,
          )
          .join("\n")
      : pages[0].text;
    if (!text.trim() || text.length > (pdf ? 40000 : 12000))
      throw fail("GOOGLE_OCR_TEXT_LIMIT");
    await store.complete(
      project,
      session.tenantId,
      attemptId,
      responses.length,
    );
    return {
      text,
      ...(pdf ? { pages } : {}),
      uncertain: true,
      usage: {
        provider: GOOGLE_OCR_TERMS.provider,
        model: "DOCUMENT_TEXT_DETECTION",
        units,
        reservedMicros: units * GOOGLE_OCR_TERMS.rateMicros,
        accountAcceptance: approval.acceptance,
      },
    };
  };
  return { profile, authorize, extract };
}
