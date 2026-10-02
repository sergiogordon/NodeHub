# Contextual reply regressions after PR40

Base: `7ecd3ff9b816dbb3ebccccaba9166bf24f73f226` (PR40).
The earlier local reply/Windows branch is retained unchanged. This follow-up
contains only the missing reply safeguards and their tests.

PR40's Needs reply queue, automatic editable preparation, Next reply, saved
edits, copy workflow, visible warnings and exact-message send review remain.
An ordinary flagged request still returns `state=hold`, `risk=review`,
`LICENSE_FLAGGED` and an editable draft. Sensitive and incomplete-context holds
have no draft. Provider delivery gates and confirmation semantics are unchanged.

## Corrections

- Planned maintenance is distinct from observed connection trouble. Router/offline
  replies always ask for current app/network verification without inferring
  completed checks from message wording; multiple ordinary intents are retained.
- A token denomination or financial context identifies UP questions. Ordinary
  "set up" and "app is up", including uppercase wording, do not create rewards
  paragraphs.
- Device follow-ups use the recent issue and details already supplied, including
  labeled and unfamiliar models. App setup and second-license questions have
  separate wording. Repository knowledge does not establish one-license-per-
  device eligibility: compatibility, binding and activation remain with Unetwork.
- Provider messages sort before context selection, retaining up to nanosecond
  precision without modifying input. Same-time cross-participant boundaries
  require review; an unambiguous newer owner answer suppresses another draft.
  UI history and auto preparation use this normalized ordering.
- All bounded unanswered messages participate in safety classification. More
  than eight unanswered messages, or missing earlier history without a returned
  owner boundary, require full-history review. Answered old issues do not return
  as current restrictions.
- Drafts revalidate the selected thread and session after conversation reads.
  Batch/page and final HTTP response boundaries recheck the session as well.
- Client validation checks request/license identity, counts, limits, and state/
  draft consistency while accepting PR40's legitimate flagged editable holds.

## Verification and evidence boundaries

`server/message-assist-http.test.mjs` drives a real loopback BFF HTTP session:
an ephemeral test wallet signs the challenge; synthetic provider responses expire
the session or trigger successful/denied refresh during the final conversation
read. Expiry and denial return 401 without a draft; successful refresh retains
the flag review. No provider message endpoint is permitted by this harness.

The expanded `npm run test:messages:browser` checks the current workflow at
375, 768, 1280 and 1440 pixels. The controlled history uses the production
normalizer; a second synthetic UI thread maps to the captured fixture BFF thread.
Actual selected-thread ownership, lease, participant and historical restrictions
are covered separately by the provider-contract integration and unit tests.
Send confirmations are simulated responses, never delivered upstream. External
browser requests are blocked. Reports/screenshots are under
`artifacts/message-drafting/`.

The synthetic browser run passed 84 checks with no browser exceptions. Focused
messaging/support tests passed 90 checks. Lint, TypeScript/build, contract/secret/
client/bundle audits, anonymous canaries, provider integration and Worker dry-run
passed. These are local fixture checks, not deployed/customer acceptance.

Unmodified Windows main reproduces 11 server failures (1,108/1,119 passing) and
26 CI-script failures (93/119 passing). The follow-up reproduces the identical
server failure set (1,132/1,143 passing), with 24 additional passing tests and
zero skips. Windows path/ACL/OCR fixes from `4e9f61e` are kept outside this reply
branch; a separate verification worktree can reuse that reviewed portability
commit for a complete local gate. Exact logs and comparisons are in the task
evidence directory. Linux/remote CI still belongs to publication review.

No push, PR, merge, deployment, migration, provider/model activation, customer
message, or financial action is included.
