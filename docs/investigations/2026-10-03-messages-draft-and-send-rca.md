# Root cause: Messages fail to draft and do not send (2026-10-03)

Scope: investigation only. No code, flag, migration or deployment was changed.
Code references are to `main` / production `8562808` unless stated otherwise.
Inputs: `NodeHub-Cursor-Handoff-2026-10-03 (4).md`, PRs #50–#53, and local
reproduction against the production validators.

## TL;DR

There are two independent problems. They look like one because a failed draft
and a disabled Send both end at "copy it yourself".

| Symptom | Root cause | Type |
| --- | --- | --- |
| "Reply draft unavailable… Luna could not verify the sources for every part of this reply" (`MODEL_UNGROUNDED_CLAIM`) | The server's claim-grounding validator rejects ordinary courtesy wording, which the prompt explicitly tells the model it may leave uncited. Acknowledgment-only threads ("ok thanks") are still sent to the model, which writes a purely courteous reply that the validator always rejects. | Bug (prompt/validator contract mismatch) |
| Earlier `MODEL_OUTPUT_INVALID` on a benign greeting | The `TIMELINE` deterministic rule flags `today`, `soon` and `before` anywhere in a draft, so "How can I help you **today**?" fails. | Bug (over-broad regex) |
| Messages never send from NodeHub | Hosted Send is off in production by design. `NODEHUB_REVIEWED_MESSAGING` is not set, migration `0019_messaging_outbox.sql` was never applied (only `inspect` runs exist), and PR #53 is unmerged. The server returns `sendingEnabled: false` and the UI shows "Copy reply". | Configuration / rollout not completed |

---

## 1. Drafting failure: `MODEL_UNGROUNDED_CLAIM`

### Where it fails

`server/support-providers/openai-responses.mjs` validates each phase. Both
`MODEL_UNGROUNDED_CLAIM` returns come from one function,
`validateClaimGrounding`, which runs after the draft phase and again after
`tone_review`:

```text
openai-responses.mjs:135  if (!validateClaimGrounding(initial, packet)) return fail("MODEL_UNGROUNDED_CLAIM");
openai-responses.mjs:143  if (!validateClaimGrounding(parsed, packet))  return fail("MODEL_UNGROUNDED_CLAIM");
```

`server/support-claim-grounding.mjs`:

- splits the draft into sentences on `[.!?]` only (commas and newlines do not split, because whitespace is collapsed first);
- requires **every letter or digit** in a non-exempt sentence to fall inside an exact `draft.indexOf(claim)` match of a model-supplied `claimSupport` span;
- exempts only sentences that fully match this closed list:

```js
const COURTESY = /^(?:hi|hello|thanks(?: for (?:the update|sharing the model and android version))?|thank you(?: for the update)?|i hear you|i understand why this is frustrating|regards,?\s*serg)[.!]*$/i;
```

### Why it fails: the prompt and the validator disagree

The production prompt (`openai-responses.mjs:90`) tells the model:

> "Only greetings, thanks, sympathy and the sign-off may be uncited."

The model reasonably leaves "Hi Mark,", "You're welcome!", "Glad that helped!",
"Let me know if you need anything else!" and "Best, Serg" uncited. The
validator accepts none of them. The `tone_review` phase makes this worse:
it tells the model to add "enthusiasm, sympathy… personable care", which adds
exactly the uncited warm phrases that the second grounding check then rejects.

### Why this conversation triggers it every time

`server/support-runs.mjs:121-122` treats every message after the last operator
message as unanswered:

```js
const lastOperator = windowMessages.findLastIndex(message => message.isMine);
const unanswered = windowMessages.slice(lastOperator + 1).filter(message => !message.isMine);
```

The screenshot's latest messages are the ULO acknowledging earlier operator
guidance ("ok", "thanks", "will do"). Main has no acknowledgment handling, so
these go to the model with `replyNeeded` effectively expected to be true. The
model writes a courtesy-only reply that has no fact to cite. Courtesy outside
the whitelist cannot pass, so the run always ends as
`availability: "unavailable"` / `MODEL_UNGROUNDED_CLAIM`.

### Reproduction (production validator, no model call)

Running `validateClaimGrounding` from `main` directly:

| Draft | Claims supplied | Result |
| --- | --- | --- |
| `You're welcome! Glad that helped. Regards, Serg` | none (prompt-compliant) | **FAIL** |
| `Hi Mark, thanks for the update! Regards, Serg` | none | **FAIL** (salutation with a name is one sentence and is not in the list) |
| `Hi there! Please restart the app. Regards, Serg` | body cited | **FAIL** (`Hi there!`) |
| `Hi! Please restart the app. Best, Serg` | body cited | **FAIL** (sign-off variant) |
| `Hi! Please restart the app. Let me know if you need anything else! Regards, Serg` | body cited | **FAIL** (closing line) |
| `Hi! It’s fine to restart. Regards, Serg` | claim `It's fine to restart.` (straight apostrophe) | **FAIL** (no quote normalization before `indexOf`) |
| `Hi! Please restart the app. Regards, Serg` | body cited | PASS |
| `You're welcome! Regards, Serg` | `You're welcome!` cited to the transcript message | PASS |

Only drafts that happen to use the exact whitelisted strings get through.

### Contributing cause: `MODEL_OUTPUT_INVALID` on benign greetings

`customerTextIsSourceSafe` (`openai-responses.mjs:52`) rejects a draft if any
`deterministicRules` fire. `server/typesafe-jev.mjs:29`:

```js
const TIMELINE = /\b(?:by|within|in|on)\s+(?:\d+\s+)?(?:hours?|days?|weeks?|months?)\b|\b(?:today|tomorrow|next week|soon|before)\b/i;
```

Verified locally:

- `Hi! How can I help you today? Regards, Serg` triggers `unsupported_timeline`.
- `Thanks, I will check and get back to you soon.` triggers `unsupported_timeline`.
- `Have you restarted the phone before?` triggers `unsupported_timeline`.

This matches the two earlier pilot attempts on a greeting that returned
`MODEL_OUTPUT_INVALID` with normal token usage (input 10,834, output 276), so
the token cap was not the cause. Open PR #51's prompt names "How can I help you
today?" explicitly, which suggests this was observed but not fixed in the regex.

### What is not the cause

- **Provider inventory flag.** It only adds a `provider_flag` review reason (`support-runs.mjs:170`); it does not block the draft.
- **Token or size limits.** Those return `MODEL_INPUT_*` or `SUPPORT_CONTEXT_*` codes, not `MODEL_UNGROUNDED_CLAIM`.
- **Binding or `licenseId` (PR #50).** That is fixed and deployed. A binding failure would never reach the model.
- **Workerd fetch (PR #49).** That is fixed. The receipts show completed provider calls.

### State of open PR #51 (`7f2fa5f`, not deployed)

PR #51 changes the prompt to list the exact courtesy whitelist and adds an
uncertainty-declaration exemption. That only partly fixes the mismatch: the
model must still produce exact strings. It does not handle acknowledgments,
quote drift, tone-review additions or the `TIMELINE` false positive. The
handoff also notes that its broad timeline/guarantee grammar caused repeated
false-positive review cycles. The 11 uncommitted files on the operator's
Windows checkout (the acknowledgment handling) are **not in this repository**
and could not be inspected.

---

## 2. Send failure: hosted Send is not activated

### How it is wired

- `server/bff.mjs:1165-1167`. Hosted messaging is enabled only when **all** of these are true: `mode === "live"`, `NODEHUB_DEPLOYMENT === "cloudflare-workers"`, `NODEHUB_REVIEWED_MESSAGING === "1"`, and a D1 binding is present.
- `server/bff.mjs:1388`. If it is not enabled, the legacy `createLicenseMessaging` is used. In production that always reports `sendingEnabled: false`, because `production-config.mjs:38` forbids `messagingLiveAccepted`.
- `src/components/license-messaging.tsx:379, 481, 498`. When `sendingEnabled` is false, the UI shows "Sending from NodeHub is unavailable. Copy your reply to send it in Unetwork." and the primary button becomes **Copy reply**.

### Verified state

- `wrangler.jsonc` on `main` does not contain `NODEHUB_REVIEWED_MESSAGING` (grep returns no matches).
- The `Messaging schema` workflow has only two runs, `37140323934` and `37140325819`, both `operation=inspect`. There is **no `apply` run**, so `0019_messaging_outbox.sql` is not in staging or production D1.
- PR #53 (which adds the flag to both environments) is draft and unmerged.

This is the documented, intentional gate in `docs/features/messages/reviewed-messaging.md`
(steps 3–5), not a defect.

### Ordering hazard to avoid

If PR #53 merges **before** 0019 is applied, `durable-license-messaging.mjs:134-155`
calls `outbox.ready()`, which throws. The catch then sets
`sendingEnabled = false` **and** `deliveryUnconfirmed = true`. The UI then
treats every eligible conversation as having an unresolved send
(`license-messaging.tsx:377-378`), which disables the composer and shows
"Check the last send result before replying again". That would be worse than
today's state.

---

## 3. Fix plan (for the delegated agent)

Keep every existing boundary: tenant, ownership and authorization re-reads,
sensitive-topic holds, blocks and opt-outs, the full-coverage requirement for
substantive sentences, the account-status evidence rule, and the
mixed-promise checks.

### A. Drafting (code change, normal release via `main`)

1. **Deterministic acknowledgment short-circuit before the model call** (`server/support-runs.mjs`, before `brain.prepare`). If an operator message precedes the unanswered messages, and every unanswered message matches a closed acknowledgment vocabulary (`ok`, `okay`, `thanks`, `thank you`, `got it`, `will do`, `noted`, `perfect`, `great`, plus emoji or punctuation), and none contains a question, digit, URL, device or diagnostic term, or restricted topic, then complete the run as `availability: "no_reply"` with a distinct reason such as `ACKNOWLEDGMENT_ONLY`. Make no model call and spend no budget. In the UI, show "No reply needed" separately from "draft unavailable", and keep the owner's text. Also add a prompt line: "If the unanswered messages only acknowledge earlier operator guidance, return replyNeeded=false and customerDraft=null." This is the handoff's dirty-tree design; port it from the operator's checkout if it is available.
2. **Replace the closed `COURTESY` sentence list with a bounded courtesy grammar** (`server/support-claim-grounding.mjs`):
   - Strip a leading salutation clause before sentence coverage: `^(?:hi|hello|hey|good (?:morning|afternoon|evening))(?:\s+[\p{L}'’-]{1,30}){0,3}\s*[,!.]`, which covers names and "there".
   - Exempt whole sentences from a reviewed set of gratitude, acknowledgment, closing and sign-off phrases: `you're welcome`, `glad (?:that|it|this) helped`, `happy to help`, `thanks for (?:reaching out|letting me know|the update|your patience)`, `let me know if you (?:have any (?:other )?questions|need anything else)`, `(?:regards|best|thanks|cheers|kind regards),? serg`.
   - Require that exempt text contains no digits, URLs, emails, `will` or `going to` with an outcome, account or reward or withdrawal terms, or `GUARANTEE`/`TIMELINE` hits.
   - Keep the rule that every other letter or digit must be covered.
   - Make the prompt state the same grammar, from one shared exported constant so the prompt and validator cannot drift again.
3. **Normalize typography before matching.** Apply `normalize("NFKC")` and map `‘’`→`'`, `“”`→`"` and `–—`→`-` to both `customerDraft` and each `claim` before `indexOf`. Compute coverage on the normalized string; the stored draft does not change.
4. **Tone-review fallback.** If the initial draft passed every check (`validOutput`, `customerTextIsSourceSafe`, `validateClaimGrounding`) but the tone-review output fails grounding or tone, return the **initial** draft with a `tone_review_unavailable` review reason instead of failing the whole run. Never go the other way: a failed initial draft must still fail, even if the tone-review output is benign (this is handoff failure #3). Also tell the tone-review phase it must regenerate `claimSupport` for the revised text and may add courtesy only from the shared grammar.
5. **Narrow `TIMELINE`** (`server/typesafe-jev.mjs:29`). Treat `today`, `soon`, `before` and `tomorrow` as a timeline only in a commitment context, for example `\b(?:will|should|expect|going to|by|until|guarantee\w*)\b[^.!?]{0,40}\b(?:today|tomorrow|soon|next week)\b` or the reverse order. Keep the numeric `within/in/by N days` rule unchanged. Add regression tests for "How can I help you today?", "Have you restarted it before?" (allowed) and "Your reward will arrive today", "It will be fixed soon" (still rejected).
6. **Fixed-category rejection receipts**, already present in PR #51. Record which stage failed (`schema`, `source_safe:<rule>`, `grounding:uncovered|unknown_source|account_scope`, `tone`) without storing customer or model prose, so the next live failure can be diagnosed from the run record.

Also address these handoff test failures with this work:

- **`support-context-window.test.mjs:23`**, restricted fixture returns `SUPPORT_RUN_STALE_INPUT`. `support-runs.mjs:164-166` overwrites an existing `CONVERSATION_RESTRICTED` reason during the final authorization re-read. Keep the barrier, but preserve the earlier hold reason (`reason = reason ?? "SUPPORT_RUN_STALE_INPUT"` for the restricted branch; still always null the result).
- **`openai-responses.test.mjs:179`**: resolved by the item 4 rule above (initial-phase rejection is final).
- **`support-brain.test.mjs:112`**: re-evaluate after the template/decline-scope restoration. The persisted reason should still name human review when Jev is unavailable.

### B. Send (operator rollout, no code change required)

Follow `docs/features/messages/reviewed-messaging.md` in this order. Each step needs the
operator's explicit approval, as the handoff requires.

1. Run the `Messaging schema` workflow with `operation=apply` on the exact `main` SHA, staging first, then verify with `operation=inspect`. Repeat for production.
2. Only after both environments report the outbox table and both unique indexes, merge PR #53. The normal `deploy.yml` then runs staging acceptance and promotes to production.
3. Do the authenticated acceptance on one genuinely unanswered, safe question: approve the exact recipient and text, confirm Send, and record the readback.
4. Rollback: remove `NODEHUB_REVIEWED_MESSAGING`. Keep the outbox table and its receipts.

Do not merge PR #53 before step 1 (see the ordering hazard above).

### Acceptance criteria

- Acknowledgment-only thread: `no_reply` / `ACKNOWLEDGMENT_ONLY`, with no model call.
- A genuine question with a greeting, a closing line and curly apostrophes: `generated`, with every substantive sentence still cited.
- A draft containing an uncited factual sentence: still `MODEL_UNGROUNDED_CLAIM`.
- `npm run verify` and `scripts/luna-support-browser-check.mjs` pass. Production Worker dry-run passes.
- Send is visible only after the 0019 apply plus PR #53, and the composer is never blocked by `deliveryUnconfirmed` from a missing outbox table.
