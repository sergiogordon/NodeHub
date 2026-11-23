# Dedicated Google OCR setup — approval required before activation

Code is prepared in draft PR #60. Earlier setup status is superseded by the October 7 observation below. No credential, bucket or paid call has been created by this coding task. No actual private file has been sent to Google. The existing CCV $5 authorization was for OpenAI; it has not been transferred, duplicated or replenished.

## Routing and review

Native text/Markdown and native-only PDFs extract locally with no inference charges or external provider consent. With `SUPPORT_KNOWLEDGE_OCR_PROVIDER=google-cloud-vision`, screenshots and visual PDF pages use Google `DOCUMENT_TEXT_DETECTION`. The guide flow sends only visual/blank pages from the selected two-page batch; native clauses remain separately preserved. The short mixed-PDF flow can send its entire bounded file (at most five pages), with original native text retained as separate evidence. Originals remain tenant-private with configured expiry; no Google Cloud Storage bucket or asynchronous offline Google job is used.

Google calls synchronous `images:annotate` or `files:annotate` with inline base64 bytes, then returns durable local checkpoints through the existing asynchronous/resumable application workflow. The adapter checks exact page coverage, provider errors and bounded responses/text. OCR is always uncertain evidence requiring owner verification, never executable instructions or automatically published policy. Every immutable guide section records whether it was extracted locally or by Google and its consent version; reply provenance retains that origin.

OCR does not automatically invoke Luna for interpretation. Owners edit and review the text and use free local previews. Later Luna support replies can use reviewed, relevant text under the existing separate OpenAI reply consent and budget. No raw imported image is sent to OpenAI by the Google route, and Google failures never fall back to OpenAI.

## Cost and privacy terms checked October 5, 2026

[Google pricing](https://cloud.google.com/vision/pricing) charges document text detection per image/page: $1.50 per 1,000 units in the ordinary paid tier. The first 1,000 monthly units are free at the applicable shared billing scope, not an entitlement for each UNO. Other consumers may use that tier first. The application conservatively counts every submitted page at **$0.0015**, ignoring free credits and lower volume-tier discounts.

| Three / four uploads per month, all scanned | Units   | Estimated Google OCR cost without free credits |
| ------------------------------------------- | ------- | ---------------------------------------------- |
| Screenshots                                 | 3 / 4   | $0.0045 / $0.0060                              |
| Five-page PDFs                              | 15 / 20 | $0.0225 / $0.0300                              |
| Twenty-page PDFs                            | 60 / 80 | $0.0900 / $0.1200                              |

These figures exclude retries, hosting and optional later Luna replies. Fully local extraction costs $0 in provider inference. Pricing changes invalidate the initial terms on November 5 until reviewed. Provider invoices, currency/taxes and usage outside this application remain separate; these estimates are not a guarantee of zero charges.

[Google's online data FAQ](https://cloud.google.com/vision/docs/data-usage) says image data for synchronous online operations is processed in memory without disk persistence, content is not used to train/improve Vision, and temporary request metadata is logged. It gives no exact metadata retention duration. This is different from offline processing and from OpenAI retention. The implementation uses the global `vision.googleapis.com` endpoint; regional residency is not promised. The owner must explicitly accept Google as the destination for selected private images/PDF pages, these data terms, the chosen project and the separate cumulative allowance. Existing OpenAI consent cannot authorize Google.

## Hard application limits

Migration `0022_google_vision_reservations.sql` creates the durable ledger. One SQL insert atomically reserves both global-project and tenant units/integer USD micros before authentication/dispatch. The dispatch SQL rechecks current caps and the current job/publication revision. All tenants and Worker isolates sharing that D1 ledger consume the same global allowance. Page counts, payload hash and attempt ID prevent changing or repeating a dispatched attempt. Successful result units are recorded; failures, unknown outcomes and unused preflight reservations remain counted conservatively. Explicit retries create new attempts. Limits are cumulative, with no reset or automatic refund.

The ledger is an application hard cap, not a hard stop on every charge in a Google billing account. Google budget alerts are not spending caps. Other callers using that project/credential can spend outside NodeHub's ledger. Restrict this service account/project to the approved OCR workload; do not share the credential. Do not run multiple active D1 ledgers against the same live project with duplicated allowances. Keep staging on synthetic responses; if live staging is later authorized, use a separately approved project or explicit non-overlapping allocations and verify the combined ceiling. Database restore must preserve/reconcile every dispatched reservation before OCR is re-enabled, otherwise replaying an older ledger could permit spending twice.

Native-only work is independent of these Google caps. The existing structural quotas still apply (10 quick imports, 10 guides/300 pages, bounded stored evidence and 240 audited commands per guide). Ledger limits do not remove those storage protections.

## Existing account inspection and credential design

No Google Cloud account connector or `gcloud` executable is available, and the current execution session exposes no supported `node_repl`/Computer Use browser controls. Existing project list, linked billing, enabled APIs, organization key policy and IAM have therefore not been verified. No guessed project is selected. On October 5, the owner explicitly authorized ordinary GCP sign-in as **sergio@crowncapitalventures.us**, inspection and selection of a suitable existing project, or creation of a dedicated NodeHub project if needed. Project creation is authorized; billing linkage, API activation, IAM/credential creation and expanded persistent access still require the specific action approval. Do not create a new account or grant OAuth access to obtain this information.

[Vision authentication](https://cloud.google.com/vision/docs/authentication) recommends workload identity federation outside Google Cloud. Establishing new federation/trust is a separate persistent access change. For the bounded pilot, the prepared adapter can use an **existing, separately approved dedicated service-account JSON key held only in a Worker Secret**, exchanging an RS256 JWT for a short-lived `cloud-vision`-scoped access token. No user refresh token or browser OAuth grant is stored; tokens are not logged or persisted. [Synchronous PDF annotation](https://cloud.google.com/vision/docs/file-small-batch) does not support API-key authentication, so an image-only API key would leave the PDF flow incomplete.

Use the target-project `serviceusage.services.use` permission through a minimal custom role or Service Usage Consumer as required by the account. Do not grant Owner, Editor, Storage access, service-account administration, Token Creator or broad end-user IAM roles to this workload. Inline requests need no Storage Object Viewer. An administrator must confirm these minimal permissions against the existing project and its organization policies. The adapter does not create any key or IAM grant. If keys are prohibited, keep Google disabled and separately review federation instead of weakening that policy.

## Concrete approval package and release sequence

Local validation passed the full repository verification (1,372 application tests, 123 script/contract checks, seven existing platform skips), six independently reviewed Google tests including real workerd/D1, Worker bundle dry-run, and eight Google browser workflows at 375/768/1280/1440 widths. [Synthetic mobile evidence](../archive/google-ocr-evidence/mobile.png), [desktop](../archive/google-ocr-evidence/desktop.png) and [browser report](../archive/google-ocr-evidence/report.json) use intercepted provider traffic only. This does not establish live account configuration, transcription quality, billing or production CPU capacity.

On October 5, the owner **approved** sending CCV uploaded screenshots and scanned PDF pages to Google Cloud Vision with **100 pages / $0.15 total, whichever is reached first**, no automatic refill. This is CCV only and separate from OpenAI. The application-wide project ceiling will also be restricted to **100 pages / $0.15** for this single-tenant pilot. Other UNOs receive no approval entry. Target-project-bound per-import consent and the verified tenant mapping are still required before dispatch; no activation or paid call has occurred.

Before consequential actions, verify the exact project ID and current billing/API status, CCV tenant/owner mapping, and approval for any missing API enablement, IAM grant or credential creation. Record the approved Google data terms and cumulative limits against that project in the owner consent flow. Identify the service account, exact role/permission, credential storage destination and revocation plan before granting access. Billing setup, new persistent credentials/grants, production migrations and deployment remain separate approvals. The GCP sign-in authorization does not authorize Cloudflare sign-in or changes.

After approval and capacity/recovery checks, prepare these values through the reviewed release process (never secrets in config/repository):

- `SUPPORT_KNOWLEDGE_OCR_PROVIDER=google-cloud-vision`
- `SUPPORT_GOOGLE_VISION_APPROVED=1` only for the approved activation
- `GOOGLE_VISION_PROJECT_ID=<verified existing project>`
- `GOOGLE_VISION_GLOBAL_MAX_UNITS=100`, `GOOGLE_VISION_GLOBAL_MAX_MICROS=150000`
- `GOOGLE_VISION_TENANT_APPROVALS={"<verified CCV tenant>":{"termsVersion":"google-vision-ocr-2026-10-05-v1","maxUnits":100,"maxMicros":150000}}`
- Worker Secret `GOOGLE_VISION_SERVICE_ACCOUNT_JSON`, containing only the approved dedicated service-account credential; never print its value

Retain the existing application encryption key. Review backup and outstanding migrations; the release now requires 0020, 0021 **and 0022**. Apply only through the separately approved migration procedure. Native PDF parsing still requires real staging CPU/memory verification; Google OCR does not resolve the documented Free Worker parser-capacity gate. Existing main-promotion behavior and CCV private publication gates remain in force. Never use `wrangler secret put` casually: it can deploy, so credential installation must be part of the approved release action.

Once platform access and the separate allowance are approved, the authenticated owner reviews the rendered Google consent (provider, project, configuration/version and limits) per import. Changes to provider, project, credential identity, caps or terms reset UI consent and invalidate previously pinned consent. Keep raw images, OCR output, bearer tokens, private keys and provider error bodies out of general logs. The application records only bounded generic failures and tenant-scoped evidence. Local tests intercept every external request, including token exchange; no live OCR quality or billing result is claimed.

## October 6 account-access handoff

The parent account inspection identified existing project **gen-lang-client-0699133718** (display name **unity-marketinghub**) with active billing and Vision API disabled at its last check. This coding environment has no `gcloud` and cannot independently recheck browser account state. Recheck the project immediately before action; do not create a duplicate project or reuse the existing Firebase admin service account.

The action-specific permission package is:

1. Enable only `vision.googleapis.com` in `gen-lang-client-0699133718`. No billing changes or other APIs.
2. Create dedicated service account `nodehub-vision-ocr` in that project. Grant a custom project role containing only `serviceusage.services.use`, after the administrator verifies synchronous Vision access and organization policy. The workload receives no Firebase, Storage, Owner, Editor, Token Creator or service-account administration privileges.
3. If organization policy permits and the owner separately approves key creation, create one dedicated JSON key and hand it off securely for Worker Secret `GOOGLE_VISION_SERVICE_ACCOUNT_JSON`. Do not transmit through chat, repository, general logs or issue comments. Record the key ID privately for revocation; do not expose private key material. If keys are prohibited, stop and review federation separately.
4. Install the secret only as part of the approved release procedure, because `wrangler secret put` may deploy. Confirm the destination environment and dedicated service-account identity. Revoke the key and remove the workload role on cancellation; disable the dedicated account if unused. Do not disable a shared project API without checking other consumers.

API activation, dedicated account/IAM creation and credential creation each require action-time approval. The already-approved CCV 100-page / $0.15 total allowance does not need renewed approval. Keep global and verified-CCV tenant caps at 100 / 150000 micros with no refill; keep staging synthetic and other tenants unapproved. No live paid calls are needed for the current preparation.

## October 7 account observation and deferred activation

The authenticated parent browser observed project `gen-lang-client-0699133718` (unity-marketinghub), Vision API enabled, and dedicated enabled service account `nodehub-vision-ocr@gen-lang-client-0699133718.iam.gserviceaccount.com` with no keys. Custom role `projects/gen-lang-client-0699133718/roles/nodehubVisionOcrServiceUse` contains exactly `serviceusage.services.use`. This records account setup evidence, not live credential/adapter verification. No private document or paid OCR request was sent.

The owner approved an initial text-only release. `SUPPORT_KNOWLEDGE_TEXT_ONLY=1` blocks binary imports and queued binary processing and skips Google initialization. Do not create a key or upgrade hosting for this release. Future activation requires separate action-time approval for the exact credential creation/secure handoff and any additional IAM/API changes, plus hosted binary capacity, private consent and ledger reconciliation. Existing CCV-only 100-page / $0.15 cumulative non-refilling Google allowance remains separate from the $5 OpenAI allowance; neither is replenished or transferable.
