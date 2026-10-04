# Two-click single-thread messaging

The normal Send-enabled flow is now **Suggest reply → edit if needed → Send**. Generation already filled an empty composer; that behavior is preserved. The composer Send action confirms its visible recipient and exact edited text. It performs the existing server preview and confirmation in sequence, without a second review screen or a clipboard dependency.

## Cause and correction

The reported Copy-only screen was expected while hosted sending was disabled: PR #53's activation and migration 0019 were explicitly paused. It was not an insertion failure. A generated reply had already reached the editable composer. When sending was enabled, the old flow still required Review reply and then Send reply, adding an unnecessary product step.

Copy also waits for reviewed-feedback authorization before writing the clipboard, then waits for a separate copy-receipt authorization. Both operations intentionally revalidate current ownership, consent and the latest message twice. Regression coverage demonstrates that the later check catches a revocation between reads. These protections remain. Copy now distinguishes checking the conversation, clipboard completion, and receipt verification. Local controlled delays identify these stages; they do not establish the user's production latency or prove a live 20-second cause.

The Send pipeline captures the clicked text once. A generated reply receives its approved unchanged/edited feedback only at Send. A fresh server preview is compared against the composer’s opaque account/recipient/lease/thread binding and latest message ID before confirmation. This replaces the recipient check previously provided by the second review screen. Changed targets or conversations stop before confirmation, including manually written replies and templates. The durable server still rechecks the session, ownership, participant, consent, conversation input and exact approved body before its at-most-once dispatch, followed by owner-scoped readback.

A regression also exposed an older conversation snapshot clearing a newer uncertain Send. The UI now tracks read epochs: only a read started after the uncertain outcome may reconcile it. A historical successful receipt cannot clear a newer unresolved dispatch or claim that the newer message succeeded. Unknown outcomes retain the saved text and block another Send; refreshing reads history and never automatically resends.

Generation, plain Enter, refresh, and late model results cannot send. Send and Copy are disabled during generation or failed/incomplete revalidation. A synchronous pending-request guard blocks repeated clicks. Switching threads aborts the old UI request and preserves local drafts; verified delivery only clears the matching clicked draft.

## Validation and evidence

All customer text in new regression fixtures and browser screenshots is synthetic. Every browser Send endpoint is intercepted, external browser traffic is blocked, and no paid model or customer Send is performed. Four viewport widths are covered: 375, 768, 1280 and 1440 pixels.

The final validation receipt and screenshots are retained locally with the task evidence. Coverage includes automatic insertion, editable generated text, one-click Send success, preview rejection, ownership failure, stale input, duplicate clicks, generation races, thread switching, clipboard denial and staged timing, uncertain delivery, historical receipts, reload recovery, expired sessions, and the existing router/device/context regressions.

Verified locally: **1,338 server tests passed** with `--test-concurrency=2`; **116 final focused Send/BFF tests passed**; **123 script tests passed with 7 existing Windows skips**; **12 provider checks passed**; **72 native-draft browser checks and 124 policy HTTP/browser checks passed**, with no page errors. The isolated browser CLI inspection also passed and closed its own session. Lint, typecheck, build, authenticated settings checks, contract/secret/client/bundle audits, public canaries and Worker dry-run passed.

Two default-concurrency `npm run verify` attempts stopped at the existing populated-messaging BFF fixture test with `ECONNRESET`. The BFF file passed all 78 tests in isolation on both this branch and unchanged main; the complete server suite passed with bounded concurrency. The unconstrained command is not reported as green, and exact-head hosted Verify CI remains a required release gate. The initial full baseline also lacked a build for its client-artifact test; after its build, all four client-artifact checks passed.

Production-only npm audit reports zero advisories. The full audit reports **4 existing development-tooling advisories (2 moderate, 2 high)** in the unchanged dependency set: brace-expansion and the Wrangler/miniflare/undici chain. Unchanged main reports the same findings. This messaging branch does not run `npm audit fix` or change shared dependencies; the findings remain explicit for release review.

The screenshot transfer steps have platform blockers. The current Library materialization helper fails on this Windows executor with `AttributeError: module 'os' has no attribute 'setxattr'`; the cloud worker inspected the source screenshot. The supported screenshot upload helper stops before preparation with `Library prepare_uploads is not available`. The before/after PNGs remain local, and neither successful local source-pixel inspection nor Library upload is claimed.

## Reviewed rollout

This branch changes no Worker flags, credentials or migrations. Base: `62f624f6666bf2f10c97b42b1ec98840d14db5a0`.

1. Publish the final local commit for exact-head review and Verify CI. Release the reviewed UI/runtime change through the normal main → staging acceptance → production smoke workflow. Sending remains disabled during this release.
2. Separately approve the reviewed schema operation at the resulting pinned main SHA. Inspect staging and production inventory first. Apply only `0019_messaging_outbox.sql` to staging and verify its table and all three indexes; then apply and verify production. The bounded schema script refuses any other pending migration or a conflicting definition. No migration is edited here.
3. Refresh reviewed activation PR #53 against that main, review its exact head, pass CI, and merge its `NODEHUB_REVIEWED_MESSAGING=1` staging/production flags through the normal release workflow. The runtime fails closed without the required durable duplicate-protection indexes. No new provider credentials are required.
4. Any real customer Send acceptance requires approval of that exact recipient and message text. This task does not perform one. Rollback disables the sending flag while retaining outbox records, particularly unresolved deliveries.

The last schema runs recorded in GitHub were the October 3 read-only inspections `37140323934` (staging) and `37140325819` (production). They are historical evidence, not a substitute for a fresh inventory before an approved application. PR #53 remains draft and open at `88ebb8f9c056fed9de9c81fc096c408c072ebc29`.

Unchanged migration 0019 SHA-256: `8045b1ed2d52373974af63653f7dfc7978d1f37d37534e31819291f50aa3fbe1`.
