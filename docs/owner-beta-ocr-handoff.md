# Private beta Google OCR integration

Prepared from deployed beta source `02eb8d3bf8712ce68b9579482e8112b28ce8f6b9`. The release owner combines production-only modules from `d3b24176008f818ac3d9ce941873e594bcfbc9a6`. This change is inactive with the current configuration. No live OCR, credential access/export/copy, external migration, grant, deployment or publication was performed.

## Capability and storage boundaries

Export `OwnerBetaOCR` from `server/owner-beta-ocr-worker.mjs` in the existing production main module, preserving its default handler and all existing named exports. The capability exposes exactly `profile(credentials)`, `authorize(credentials, consent)` and `extract(credentials, {receiptId,image,mime,pageCount,consent})`. Credentials are transient existing beta session handle/bearer; no reusable authorization token is returned. Tenant, project, budget, URLs, SQL, storage and provider credentials cannot be supplied by the caller.

Production uses its existing Google Worker Secret and canonical D1 `a271f28f-f14a-4ad4-996a-5da42b46418f`. It writes only reservations/phase/scoped acceptance audit and hashes. Originals and OCR results stay in encrypted beta D1 `167f457a-fded-49a3-94ab-2d5b00b95869`. The existing production `BETA_PROOF_DB` binding reads current beta proof and writes only the new dispatch receipt phase. Neither application key nor Google secret crosses the binding. No separate broker, key installation, Google IAM grant or GCS bucket is needed.

Canonical owner is fixed to `acct_0a61587b405e4210b9fce96dbf3b498b`; beta owner is fixed to `acct_16cf963c3e7d43ec9c9fb174de9b232c`. The broker independently resolves the canonical owner and verifies the same durable beta wallet/subject, current provider identity, origin, session timestamp/chain/expiry, affirmative current Google disclosure/audit and the owner testing window. Native and identity proofs cannot become OCR proofs. Profile preserves native import metadata for an owner who declined Google.

## Dispatch protocol

1. Beta's trusted extraction path validates actual bytes/pages and its decrypted running job lease, then prepares a 60-second maximum receipt pinned to source retention, job revision, scoped session/consent/testing/configuration, MIME, units and payload digest. Attempt names bind beta account, job kind/ID/revision, original lease/batch attempt, digest, MIME, selected page payload/count and configuration. No bytes or bearer are persisted in the receipt. Preparation replays converge; at most 1,000 metadata receipts can exist for the fixed owner.
2. Production reserves and atomically claims the existing canonical cumulative ledger. Project `gen-lang-client-0699133718`, global and owner ceilings remain exactly 100 units / 150,000 USD micros. Production and beta consume one ledger. Existing reservations, including the last observed one used unit, are retained; a fresh canonical read supplies actual usage. There is no beta allowance, refill or refund. Direct production's original lease/session SQL remains unchanged.
3. After minting the short-lived Google token, production checks current proof and performs a conditional beta receipt transition from prepared to dispatched, joining the current job revision, retention/purge, session/owner identity, current audited Google acceptance and testing revision. Exactly one changed row is required. This is the authorization linearization point immediately before Vision.
4. Production checks the job/session/consent/testing again after Google. Beta's final encrypted result write also joins receipt/current consent/session/testing inside its SQL CAS. Guide job and page/section writes share the existing D1 transaction. A withdrawal between result return and persistence cannot save OCR text.

This is an ordered **two-database protocol**, not a distributed SQL transaction. Failed intermediate operations permanently consume canonical reservations. A competing or restarted caller cannot claim a dispatched reservation. A lost/uncertain provider response is never automatically retried or refunded; an explicit job retry creates a new pinned attempt. Cancellation or withdrawal ordered after dispatch authorization is in flight and cannot retract submitted Google data. It still prevents result persistence. Simultaneous atomic membership/configuration across the two D1 databases is not claimed; the fixed monotonic shared budget remains enforced.

## Exact activation proposal — separate action-time approval

The review/approval must bind the combined immutable source/tree/artifact and these exact changes:

- Apply `migrations/0033_owner_beta_ocr_receipts.sql` **only to beta D1**, after backup/schema collision review. Do not apply it to canonical production D1. No canonical schema addition is required; retain existing `dispatch_acceptance_json` from 0025. Do not apply canonical 0028/cutover/legacy retirement.
- Add a beta private service binding named `OWNER_BETA_OCR` targeting existing production service `nodehub`, entrypoint `OwnerBetaOCR`, limited by its three explicit methods. This expands persistent access to use the existing production Google credential for the owner’s selected beta pages and to transition beta receipt rows through existing `BETA_PROOF_DB`.
- Set production `OWNER_BETA_OCR_ENABLED=1` and export the named entrypoint from its existing main. Preserve production handlers, cron, queue, budgets, Google secret identity, direct OCR and scheduling.
- Set beta `OWNER_BETA_OCR_ENABLED=1` and `SUPPORT_KNOWLEDGE_TEXT_ONLY=0`, with the private binding present. The safety assertion refuses binary beta activation without that binding and refuses a Google secret in beta. Keep self-service/provider egress/customer sends/background/cron/executors disabled and the exact-IP/owner restriction intact. Google outbound URLs remain blocked in beta transport.
- Keep beta testing paused. The owner may later approve and temporarily resume one bounded real OCR test, after observing current Google credential identity/project/terms, the genuine account acceptance, canonical remaining units/micros and the actual selected user-reviewed source. No publication until the owner has reviewed actual resulting content. Existing saved UNO summary and unsent drafts are not seed content and must remain intact.

Revoke by pausing beta testing, removing the beta service binding and disabling the OCR flag, then restoring text-only beta configuration. Do not delete/rewrite/refund canonical reservations or rotate/remove the existing shared production credential as part of revoking this beta capability.

## Integration hunks and evidence

Changes to shared BFF, beta safety, session proof, knowledge/guide services and storage are small named hunks; the production main needs only the named re-export. No frontend component or layout is changed. The release owner performs combined browser checks at the normal responsive widths and production-default-handler verification. Local tests use synthetic keys, images/PDFs and mocked identity/OAuth/Vision. Real extraction quality, private content acceptance and billing remain unverified until the approved owner-controlled test.
