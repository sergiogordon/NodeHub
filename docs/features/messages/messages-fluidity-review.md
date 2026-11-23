# Messages interaction review

## Findings before implementation

The default All queue mixes outstanding replies with answered threads. Draft
preparation requires a separate click after opening a thread. Two nested
Decision details disclosures hide an escalation action and retry information.
The suggestion is duplicated above the editable composer. Reply review adds a
checkbox that repeats the explicit confirmation button. Production sending is
disabled, but that limitation only appears after attempting review. Processing
another reply requires returning to the inbox.

## Failure cases to verify before merging

- The reply queue includes ready drafts and unreviewed inbound messages, and
  excludes answered/archived conversations without hiding them from All.
- Opening an eligible inbound thread prepares one suggestion; typing and saved
  drafts survive its delayed arrival, refresh, switching, and reload.
- A prior or newer answer suppresses automatic drafting. Sensitive requests
  remain manual; escalation drafts are editable and never sent automatically.
- Flag warnings, preparation errors, retry actions, and missing consent are
  visible without opening a disclosure.
- Copy uses the exact current text, never calls preview/confirm, never clears
  the draft, and never marks a conversation answered. Clipboard failure gives a
  useful fallback. Selecting Next reply also preserves unfinished text.
- Sending capability comes from the server. Missing or false capability must
  not lead to a dead-end review. When enabled, exact-message preview and explicit
  confirmation remain; Enter in the composer is never an implicit send.
- Refresh/session changes cancel stale results. No control or warning migrates
  into a different thread. Next reply uses conversation identity, not license ID.
- Keyboard navigation, long text, mobile layouts, and light/dark themes work
  at 375, 768, 1280, and 1440 pixels.

Guideline source reviewed:
https://raw.githubusercontent.com/vercel-labs/web-interface-guidelines/main/command.md

The deployment keeps live sending disabled until the provider command contract
is accepted. This UI change does not bypass that gate. Copy and confirmed
delivery remain distinct outcomes.

## Implemented and reviewed again

- Needs reply is the default and includes prepared drafts. Answered and archived
  conversations stay in All. New inbox activity invalidates older scan decisions.
- Opening an eligible unanswered thread prepares its reply automatically in the
  composer. Saved text and subsequent edits take precedence over late results.
- Next reply replaces the duplicate close control. Copy is a single action when
  sending is unavailable; it keeps the draft and does not mark the thread answered.
- Removed the repeated draft panel, nested decision disclosures, send-confirmation
  checkbox, and prominent bulk controls. Templates and evidence remain optional.
- Flag and referral warnings remain visible. Preparation failures offer Retry
  suggestion directly. Ordinary flagged requests now produce a reviewable draft.
- Messages read chronologically and initially scroll to the latest returned item.
- When server capability permits sending, Review reply then Send reply confirms
  the exact text. A late regeneration cannot alter that review. Ambiguous delivery
  pauses further sending and preserves the draft for checking.

The normal copy path is now: open conversation (draft prepares), edit if needed,
Copy reply. Next reply needs one click. Production still requires pasting the
copied reply into Unetwork; provider command/idempotency acceptance is a separate
backend requirement, not a UI preference.

## Verification

`npm run test:messages:browser` passed 56 checks with zero browser exceptions:
eight actual BFF HTTP scenarios plus twelve browser scenarios at each required
375/768/1280/1440 width. This includes clipboard denial, preserved edits and
thread-local drafts, pending requests, sensitive/referral cases, stale scans,
exact preview, ambiguous results, revoked capability, keyboard actions, long
text, and light/dark layouts. Screenshots were inspected at all four widths.
Provider and send results in this harness are synthetic; no recipient was sent
a message. Reports and screenshots are in `artifacts/message-drafting/`.

Twelve provider-contract integration checks passed, including all combinations
of the two required send gates. Focused existing messaging tests, lint,
typechecking/build, contract/secret/client/bundle audits, and the public read-only
canary passed. The full suite is gated by Linux CI because the documented Windows
path/permission failures remain unrelated to this change.

Release follows the normal reviewed merge to main and staged Cloudflare workflow.
No schema migration or sending-gate change is included.
