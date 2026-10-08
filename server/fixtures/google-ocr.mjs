import assert from "node:assert/strict";
import { GOOGLE_OCR_TERMS } from "../support-providers/google-vision.mjs";
/** Synthetic ephemeral credentials; no live Google account or API calls. */
export async function configureSyntheticGoogle(
  h,
  { maxUnits = 100, globalUnits = 200, accept = true } = {},
) {
  const key = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const der = Buffer.from(
    await crypto.subtle.exportKey("pkcs8", key.privateKey),
  ).toString("base64");
  Object.assign(h.env, {
    SUPPORT_KNOWLEDGE_OCR_PROVIDER: GOOGLE_OCR_TERMS.provider,
    SUPPORT_GOOGLE_VISION_APPROVED: "1",
    GOOGLE_VISION_PROJECT_ID: "synthetic-ocr-project",
    GOOGLE_VISION_GLOBAL_MAX_UNITS: String(globalUnits),
    GOOGLE_VISION_GLOBAL_MAX_MICROS: String(globalUnits * 1500),
    GOOGLE_VISION_TENANT_APPROVALS: JSON.stringify({
      [h.tenantId]: {
        termsVersion: GOOGLE_OCR_TERMS.version,
        maxUnits,
        maxMicros: maxUnits * 1500,
      },
    }),
    GOOGLE_VISION_SERVICE_ACCOUNT_JSON: JSON.stringify({
      type: "service_account",
      project_id: "synthetic-ocr-project",
      private_key_id: "synthetic-key-1",
      client_email: "ocr@synthetic-ocr-project.iam.gserviceaccount.com",
      private_key: `-----BEGIN PRIVATE KEY-----\n${der}\n-----END PRIVATE KEY-----\n`,
    }),
  });
  h.state.googleCalls = [];
  h.state.externalFetch = async (url, options) => {
    const path = new URL(url).pathname;
    if (path === "/token") {
      const form = new URLSearchParams(options.body),
        jwt = form.get("assertion").split(".");
      const claims = JSON.parse(Buffer.from(jwt[1], "base64url"));
      assert.equal(
        claims.scope,
        "https://www.googleapis.com/auth/cloud-vision",
      );
      assert.equal(
        await crypto.subtle.verify(
          "RSASSA-PKCS1-v1_5",
          key.publicKey,
          Buffer.from(jwt[2], "base64url"),
          new TextEncoder().encode(jwt[0] + "." + jwt[1]),
        ),
        true,
      );
      return Response.json({
        access_token: "synthetic-only",
        token_type: "Bearer",
        expires_in: 300,
      });
    }
    const body = JSON.parse(options.body),
      request = body.requests[0];
    assert.deepEqual(request.features, [{ type: "DOCUMENT_TEXT_DETECTION" }]);
    assert.equal(options.redirect, "manual");
    h.state.googleCalls.push({
      path,
      pages: request.pages ?? [1],
      bytes: Buffer.from(
        request.inputConfig?.content ?? request.image.content,
        "base64",
      ).length,
    });
    if (h.state.onOCR) await h.state.onOCR();
    if (h.state.googleError)
      return Response.json(
        { error: { message: "Synthetic private error" } },
        { status: 503 },
      );
    const pages = request.pages ?? [1];
    const responses = pages.map((pageNumber) => ({
      context: { pageNumber },
      fullTextAnnotation: {
        text: h.state.ocrText ?? `Check connection. Source page ${pageNumber}.`,
      },
    }));
    if (h.state.googleIncomplete) responses.pop();
    return Response.json({
      responses: path.includes("files") ? [{ responses }] : responses,
    });
  };
  h.restart();
  if (accept) {
    const status = (await h.call("/api/account/acceptance")).body.data;
    const result = await h.call("/api/account/acceptance", { scope: status.scope, revision: status.revision, mutationId: crypto.randomUUID(), action: "accept_google", termsVersion: status.termsVersion, privacyVersion: status.privacyVersion, googleVersion: status.googleVersion });
    assert.equal(result.status, 200, JSON.stringify(result.body));
  }
  return {
    consent: true,
    ocrProvider: GOOGLE_OCR_TERMS.provider,
    ocrTermsVersion: GOOGLE_OCR_TERMS.version,
    ocrConfigurationId: `synthetic-ocr-project:synthetic-key-1:${globalUnits}:${globalUnits * 1500}:${maxUnits}:${maxUnits * 1500}`,
  };
}
