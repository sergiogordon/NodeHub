# Google OCR account acceptance

Draft integration change based on verified production `bfd9384a1af34e889ac8d1ab08809a92ac6ad092` (PR67). No deployment, migration application, customer send, paid inference, Google project/IAM/credential change, or additional tenant activation was performed.

## Behavior

NodeHub's wallet sign-in also provisions first-time accounts; there is no separate signup form. The authenticated Cloudflare/D1 workspace now presents terms/privacy review immediately after either first sign-in or an existing session bootstrap. Signing in is explicitly not agreement. Existing sign-ins and old upload checkboxes create no acceptance records.

The choices are **Accept terms and allow Google OCR** and **Accept terms without Google OCR**. The latter permits workspace access and native PDF extraction while visual OCR stays blocked. Privacy choices also provides **Withdraw Google OCR permission**. Withdrawal stops future dispatches and cannot recall data already sent. Opening Privacy choices preserves mounted workspace components and unsaved edits.

Google upload checkboxes are replaced by an informational notice and Privacy choices link. OpenAI upload controls retain their separate existing approval behavior. Google OCR still requires approved tenant/provider configuration, exact provider terms/configuration, current account acceptance and current owner/session. The Node rollback/local profile without D1 retains existing non-Google workspace access; it cannot enable Google OCR because the Google adapter already requires D1. Synthetic demos create no acceptance.

## Versions and exact disclosure

- Terms: `nodehub-terms-2026-10-08-v2`
- Privacy: `nodehub-privacy-2026-10-08-v2`
- Google OCR: `nodehub-google-ocr-2026-10-08-v1`

Authoritative text is `ACCOUNT_DISCLOSURE.googleText` in `src/lib/account-disclosure.mjs`, reused by the acceptance screen and `/privacy#google-ocr`. The updated terms link to that specific disclosure. Material changes to any document require a version bump; backend compares all three versions and does not infer or backfill agreement.

> When you choose visual text extraction, NodeHub sends your uploaded private image or selected PDF pages, including any personal information in them, to Google Cloud Vision to detect text for your private support knowledge. Native PDF text is extracted locally. Google states that online image data is processed in memory without disk persistence, that it temporarily logs request metadata, and that it does not use submitted content to train Cloud Vision. NodeHub keeps private source files for the displayed retention period (up to 30 days), and retains extracted drafts, published knowledge and revision history for account operations; replacing or archiving knowledge does not erase its history. Contact the NodeHub operator about deletion. Your acceptance applies only to Google OCR in this account; other providers and reply generation require their own approvals. You must have permission to submit the content. You can decline or withdraw Google OCR permission in Privacy choices; this stops future OCR dispatches, but cannot recall data already sent. Approved account spending limits still apply, and uncertain attempts consume reservations.

Google handling statements were checked against [Google's Vision Data Usage FAQ](https://cloud.google.com/vision/docs/data-usage) on 2026-10-08. This product choice records NodeHub disclosure acceptance; it does not accept an external agreement on a user's behalf.

## Backend contract and audit

`GET /api/account/acceptance` returns scoped status, revision, current document versions/text, decision and actual acceptance time. `POST` accepts exactly `{scope,revision,mutationId,action,termsVersion,privacyVersion,googleVersion}` with `action` equal to `accept_google`, `decline_google` or `revoke_google`. Scope comes from verified tenant/subject identity, not request authority. POST requires same-origin JSON, active authenticated account access and the current revision. The accepted choice and an immutable audit event commit in one SQL transaction. Unknown outcomes can retry the identical mutation without a duplicate event; a later change fences old retries.

Google authorization always reads fresh durable acceptance. Upload `consent:true` cannot substitute for acceptance. Google dispatch SQL checks the acceptance revision/versions/decision, active durable session/account, the existing extraction lease and the existing cumulative limits. Every actual dispatch records its acceptance proof in `luna_ocr_reservations.dispatch_acceptance_json`; returned usage includes the same proof. Upload-time job provenance keeps its original acceptance, while a later withdrawal/reacceptance is correctly recorded at dispatch. No fallback provider is introduced. The current reply allowance, OCR reservations and published knowledge are preserved.

## Integration with Settings PR68

Base PR68: `2e15e6676ba495fb9b8a9e7d312f7b0bffb360c7`. This PR preserves all existing `LunaKnowledge`, `LunaGuides` and `GoogleOCRConsent` exports/props, filenames and internal identifiers.

1. Keep PR68's `SettingsPages` route split and direct `LunaKnowledge` mount on `#/settings/support-knowledge`.
2. In `src/App.tsx`, retain this PR's `LazyAccountAcceptance` declaration and authenticated-content wrapper around `DailyAllocationsProvider`, keyed by session/account/organization/expiry. Keep PR68's changes inside that wrapper. Pass `demo` for synthetic sessions or when session `accountAcceptanceAvailable !== true`, and `onUnauthorized={expireSession}`. The actual Google backend remains acceptance-enforced regardless of this UI capability flag.
3. In `src/components/luna-knowledge.tsx`, keep this PR's Google notice/effective consent and privacy-metadata refresh; also keep PR68's `useSettingsDirty(!demo && dirty, !demo && (busy || previewBusy))` and two visible product-name substitutions.
4. In `src/components/luna-guides.tsx`, keep this PR's Google notice/effective consent and metadata refresh, plus PR68's `useSettingsDirty(dirty, busy)` hook. Its hook import comes from PR68's `src/lib/settings-navigation.ts`.
5. `server/bff.mjs` has separate acceptance imports, service construction, session capability enrichment and an isolated route block, plus the Google session-proof callback. Preserve unrelated route/session and Settings work. No Settings page component or global layout CSS is changed here.

Privacy events: `nodehub-privacy-choices` opens account choices; `nodehub-privacy-updated` refreshes only OCR metadata in upload components, preserving local text/page edits. A delayed older status read cannot overwrite a successful choice. Direct API checks still reject stale clients.

## Release requirements and verification

Apply additive migration `0025_account_acceptance.sql` through the parent-coordinated beta-first release before running this code. It creates empty scoped acceptance/audit tables and adds one nullable dispatch-audit column. **Never seed existing users as accepted.** Missing schema fails acceptance/OCR closed. Check schema collision with other migration work before integration; renumber if needed. No migration was applied remotely or locally to persistent production/staging data.

Local validation passed:

- lint; typecheck and production build; contract, secret and client artifact audits; `git diff --check`;
- full `npm test`: 1,499 backend tests, 131 CI-script tests, mocked drafting check, and authenticated settings readback/restart check;
- 14 new privacy security tests covering persistence, no fictional consent, decline/native extraction, withdrawal/queued jobs, version changes, tenant/subject switching, CSRF/origin, revoked sessions, retries/concurrent choices, atomic audit rollback, missing schema, revocation at SQL dispatch, exact dispatch proof and refreshed-session writes;
- real local workerd/D1 OCR test with mocked Google OAuth/Vision responses;
- five browser flow checks with zero browser errors and zero external browser requests; 375, 768, 1280 and 1440 widths inspected. [Browser report](google-ocr-acceptance-evidence/browser-report.json), [mobile](google-ocr-acceptance-evidence/disclosure-375.png), [desktop](google-ocr-acceptance-evidence/disclosure-1440.png).

The existing PR67 production-config test still expected text-only OCR. Only that assertion was updated to verify the already-active exact CCV Google tenant/version/100-page/$0.15 configuration; `wrangler.jsonc` remains unchanged.

Independent reviewer found and verified fixes for Node-profile gating, late status responses, dispatch-proof persistence and provider-session flush ordering. Final re-review: no code blockers; 26 targeted tests and final 14 privacy tests passed.

GitHub Actions minutes are exhausted. Required CI must not be bypassed. External `canary:public` and portal `audit:bundle` are not release evidence here; this task forbids real provider tests. An initial sandboxed bundle-audit invocation failed at network access; it was not retried externally. Parent owns integration, beta acceptance, release approval and any required live verification. No merge/deploy authorization is implied.
