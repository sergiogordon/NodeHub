# Messages batch handoff

Base: 02eb8d3bf8712ce68b9579482e8112b28ce8f6b9. Branch: codex/messages-resumable-review.

The manual workflow discovers a bounded cursor queue, creates native drafts through the existing owner-beta canonical service, persists encrypted pointers/edits with immediate tenant/subject/revision CAS, and presents edit → explicit approve → explicit send or skip → next. Reload reads saved status only. Quota, uncertainty, stale input, cancellation and partial errors preserve admitted results; no scheduler or send transport was added to the batch service.

## Central integration

Apply `docs/messages-bff-integration.patch` to shared BFF centrally. It is a named additive patch; shared BFF/worker/private RPC/package/config files were not edited in this branch. Independently review route/session/origin boundary and canonical budget wiring after merge.

Batch availability defaults off. The named patch requires **all** of `NODEHUB_MESSAGE_DRAFT_BATCH_ENABLED=1`, restricted `ownerBeta.available`, and request subject `acct_16cf963c3e7d43ec9c9fb174de9b232c`. Unavailable GET returns `available:false` without initializing storage or querying migration0031; POST fails closed. Existing production Prepare all drafts behavior/label remains. Enabled paused beta permits status reads; generation retains canonical pause/cap checks.

Migration `0031_message_draft_batches.sql` is reserved for **beta only**, applied explicitly by release owner after review. No production schema activation is implied. Enable the flag only after that schema is present; no change to production scheduling, original $5/50 cumulative ledger, maximum10/day, $0.10 native reservation, no refund/refill.

## Verification

- Independent read-only review cleared service/API/store/migration, client/editor, workspace, send approval and named patch, including delayed old-read/new-batch race.
- 18 focused mock/unit/real-SQLite tests passed, including unavailable missing-schema production, nonowner/flag/beta gates and paused status reads.
- Final offline lint, TypeScript build, BFF/storage/provider tests (1702), script tests (140), fixture provider/account checks, contract/security/client audits passed. The focused suite adds the last paused-read regression after the full run.
- Headless browser:32 checks,0 failures,0 browser errors at375/768/1280/1440. Real UI/client/batch service, loopback mock native/delivery routes only. Cursor/reload, separate approval/send, invalidated approval on edit, empty edit quick reload, stale newest inbound, uncertain send/navigation lock, cancel in-flight persistence, responsive fit, delayed selection/new-batch isolation.
- `git diff --check` and `git apply --check docs/messages-bff-integration.patch` passed.
- Browser rerun: `PLAYWRIGHT_MODULE=/tmp/nodehub-integration-browser/node_modules/playwright/index.mjs node scripts/message-draft-batch-browser-check.mjs`. Chromium defaults to local Google Chrome; `PLAYWRIGHT_EXECUTABLE` may override. All external browser routes are aborted.
- Evidence logs live in task root; browser report/screenshots in ignored `artifacts/message-draft-batch/`. No profile, Comet, credentials or live account/provider calls were used in browser validation.

Earlier stock `npm run verify` passed, but its stock public bundle audit/canary performed public read-only requests (manage settings assets, countries, bridge config). This was reported to release owner; final rerun excluded these public stages. No live unread backlog was processed or customer message sent. No deployment, secrets, grants, private RPC or shared release configuration changed.

## Remaining owner actions

Review/apply shared patch, explicitly apply beta0031, activate beta flag within owner approval, and perform only separately approved bounded real validation. No deployment was attempted; no GitHub PR is required for this local central integration handoff.
