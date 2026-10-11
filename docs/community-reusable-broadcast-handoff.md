# Community Manager reusable broadcast — release handoff

## Implemented

The standalone Community Manager now has a **Broadcast** view. The owner approves one reusable message for one selected opportunity category: welcome, engaged check-in, or useful follow-up. Other categories retain the chosen standard tone. The same approved wording is reused across eligible recipients; `{{license_name}}` is the only personalization token. It is substituted from the freshly loaded owned license alias. Missing, oversized or unsuitable names become “your node”. The UI shows an example and each recipient’s exact rendered body.

The template is limited to 1,200 characters and four substitutions. It uses the existing Broadcast message normalizer, audience discovery and Community durable outbox. No separate sender, scheduler, model allowance, credential or migration is introduced. Custom text is owner-authored, not asserted to be model-grounded. Per-tenant published knowledge still pins previews and subsequent review/delivery checks.

Explicit `broadcast` approval is stored in the existing encrypted owner policy with compare-and-swap revision control. Ordinary settings saves cannot inject different wording; older clients preserve saved wording. The owner can remove it with “Use standard wording”. Policy revision, template hash and a fresh alias render bind each recipient approval. Wording/alias changes, STOP/mute, support issues, contact, tenant knowledge, consent/session changes and delivery activation remain checked. Reusable previews reject tailored inference before a ticket/reservation/provider call.

Template approval does not approve a changed audience or activate delivery. Exact per-recipient review remains in place. The finite internal activation still binds job IDs, recipient hashes, categories, owner, timing and caps. Both `COMMUNITY_BACKGROUND_ACCEPTED` and `COMMUNITY_DELIVERY_ACCEPTED` remain false. No broad automatic sends were enabled.

## Verification

- `npm run verify`: passed; 1,955 server tests and 159 script tests, lint, typecheck/build, provider/settings fixture checks, contract/security/client audits, 85 upstream assets and public read-only canaries.
- Two subsequent additive regressions verified actual 72h packet exclusion in both mocked model phases and reusable-copy support/STOP/mute/contact/knowledge races. Final complete Community suite: 155/155 passed. Final build after mobile layout adjustment passed.
- Independent review: no blocking findings;76 focused tests, typecheck and diff check passed. The reviewed scope includes the server, typed client, UI and regression tests.
- Native Chrome via `cua_repl`: custom approval, unsaved edits, exact recipient preview, cooldown suppression, QA approval, reload persistence, removal and invalid-token validation.375/768/1280/1440 widths had no horizontal overflow; dark/light mobile inspected against the existing Community page design. The mobile navigation now uses two columns. Existing typography, color tokens, fields, feedback and disabled states were retained; no image concept was needed for this small existing-design extension.
- Test-only lifecycle commit also proves one welcome, one useful follow-up after seven days, thirty-day pause and continued waiting for a reply. Its activation fixture uses the current revision and renews only the synthetic expired session.

Evidence directory on the personal Mac: `/Users/serg/Documents/Codex/2026-10-11/task-2/`. Logs: `community-reusable-verify.log`, `community-reusable-all.log`, `community-reusable-final-build.log`, `community-reusable-boundaries.log`. Screenshots and native browser report: `community-manager/artifacts/community-reusable/`.

## Sole release-owner sequence

Owner: `01a12663-4b2a-7200-a689-2a9ffc6fa0d8`. Apply the supplied commits to the latest integrated source; preserve newer Messages/private graph changes. Base for this work is beta `84d5684`. No deployment/migration/publication occurred here.

1. Rebuild and integrate through the owner’s paired release process, preserving existing bindings, paused testing, provider permissions, delivery/background gates and budgets. No migration is required.
2. Verify owner-only Broadcast UI, save/read/replace/remove, policy revision isolation and exact personalized previews using the existing authorized owner session. This is local state/review, not permission to send.
3. For real audience acceptance, use a naturally eligible consenting owned record on the saved schedule. Historical live audit found no eligible review and Sunday is outside the saved Mon/Wed/Fri 08:00–22:00UTC schedule. The next scheduled window is 2026-10-12T08:00:00Z; eligibility still requires complete history, no open support issue, no STOP/mute and no recent contact. Never alter timestamps, eligibility, cooldowns, support state or schedule to manufacture a target.
4. A reusable deterministic message does not require paid inference. A separately requested tailored-generation acceptance needs an actually eligible record with recent 72h activity plus the already required explicit bounded paid-test authority, current consent and unpaused allowance. Do not substitute a support reply task or widen its context.
5. Real delivery remains separately gated. For an authorized owner-only record, review its exact rendered body and current recipient before source acceptance and internal finite activation. Use one approved job/recipient/category, dailyLimit 1, cumulativeLimit 1, a short explicit start/expiry window (maximum 24h), and the **current** activation revision. Do not expose a browser activation route, widen recipients or turn on general background delivery for acceptance. Record one durable receipt/readback, one provider POST, no duplicate on replay, cooldown update and unchanged unrelated tenants. The provider does not offer idempotency; uncertain attempts permit readback only, never a second POST.

Only mandatory remaining gates are release-owner integration/activation authority, natural real-recipient eligibility, and explicit paid-call authority if a live AI test is requested. Code and deterministic/browser acceptance are complete; live generation/delivery have not been claimed. No customer sends, paid inference, production writes, new grants or credential setup were performed.
