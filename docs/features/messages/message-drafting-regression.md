# Messages drafting regression

## Failure cases recorded before implementation

- A provider flag suppresses every draft, even for an ordinary support question.
- The flag masks no-message, already-answered, sensitive-request, and escalation decisions.
- Suggest reply omits the selected conversation and instead drafts against the current lease.
- Selecting a conversation loses inventory flags/status unless active-lease context is revalidated.
- A delayed suggestion overwrites text typed while the request is running.
- A failed refresh reapplies a cached suggestion as if it were fresh.
- Repeated requests fail to apply a fresh suggestion after an earlier result.
- Switching conversations leaks a saved draft, pending response, or warning to another recipient.
- An ineligible, blocked, or opted-out conversation receives a usable suggestion.

## Reproduction

Run `node scripts/message-drafting-browser-check.mjs` with Playwright available
(`PLAYWRIGHT_MODULE` may point to its entry module). This launches a loopback-only
BFF and Vite server, exercises actual drafting HTTP responses with synthetic
provider fixtures, then uses a fresh browser at 375, 768, 1280, and 1440 pixels.
Evidence is saved under `artifacts/message-drafting/`. It never sends to Unetwork.

`npm run test:messages:provider` covers the actual live-data reader and draft
service with synthetic upstream responses. It is also part of `npm test`.
It checks selected-thread flag/status retention, historical-thread restrictions,
foreign subject/license rejection, lease/ULO changes during lookup, and
contradictory blocked/opt-out records. This is provider-contract integration,
not a production credential or live-message test.

## Result

- Before the fix, the HTTP reproduction failed five cases: ordinary flagged
  drafting, answered threads, empty threads, sensitive reason precedence, and
  escalation precedence.
- The initial fix's browser run passed 24 checks: eight HTTP scenarios plus four
  interaction scenarios at each of 375/768/1280/1440 pixels. It covered pending
  edits, refresh failure/recovery, cached-result protection, selected-thread
  identity, and saved-draft isolation across switches and reloads. No browser
  exceptions or send requests occurred. Light and dark screenshots were inspected.
- Eight provider-contract checks and 75 existing focused messaging/support
  tests passed, including a repeat after the fixes.
- Lint, typecheck, build, contract/secret/client/bundle audits, and the public
  read-only canary passed.
- The full Windows verification gate is not green: the BFF run had 1,108/1,119
  passing and 11 path/storage/temp-directory failures; separately, the script
  suite had 93/119 passing and 26 Windows path/permission/line-ending failures.
  These are outside the changed application files. Linux CI is the complete gate.

## Behavior and release boundary

An inventory flag now produces an editable ordinary-support draft with
`state=hold`, `risk=review`, and `LICENSE_FLAGGED`; the warning remains visible
and does not claim the flag is resolved. Sensitive requests and official-support
escalations retain their own decisions. No-message and already-answered threads
produce no draft. Explicit blocks and missing consent prohibit drafting even if
the provider also reports eligibility.

Suggestions pass the selected conversation ID, and active selected threads
revalidate their current lease and participant before using inventory facts.
Local drafts are keyed by conversation; older license-scoped drafts remain
available through the license entry point. Failed refreshes cannot apply a
cached suggestion. The inbox uses the selected thread's alias.

The production feature uses the deterministic policy engine; the separate native
ULO model-assisted PR is not part of this fix. No migration, provider message,
or external model call is part of validation. The follow-up interface review and
expanded 56-check browser evidence are documented in
[messages-fluidity-review.md](messages-fluidity-review.md). Release uses the
normal merge-to-main Cloudflare workflow.
