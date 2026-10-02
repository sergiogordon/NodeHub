# NodeHub suggested replies: implementation and activation packet

Prepared 2026-10-02. This describes local work, not a deployed or paid-model acceptance result.

## Verified revision and scope

Current main was verified at `7ecd3ff9b816dbb3ebccccaba9166bf24f73f226`.
PR40's flagged-thread editable-draft fix is already on main. PR41 remains draft/open,
unmerged at `04ab25d141c5eacdc6bbae83e136ce6e2ae3588a`; this work does not update it.
PR30 remains draft/open, unmerged at `7e573238a11db8b0d7535cd29d4cab8f4e0e12a1`.
Its adapter/storage concepts were selectively integrated locally, rather than merging
its earlier UI or activating its provider. The independent local branch is
`codex/luna-grounded-support-20261002`, based on PR41. Local commit `a9b0a4a`
corrects the healthy-Wi-Fi and incomplete-model legacy regressions.

No real ULO message, claim, payment, remote migration, deployment, new credential,
or paid/customer-context model request was performed. Original development checkout
and PR41 are preserved. Before any new PR is presented for merge, run the requested
official Code Review on its final revision, resolve findings, and verify that revision.
Local tests do not substitute for that review. No new PR has been opened by this work.

## Root causes and corrections

The reported original screen treated a provider `flagged` fact as a blanket draft
restriction. A flag alone does not establish opt-out, a block, an archive, or a
delivery contract. PR40 on current main already separates an editable reply from
permission to send and displays the flag for manual review. Actual restrictions,
ownership failures, sensitive account actions, and reviewed-send guards remain.
The local Luna path keeps that separation and rechecks binding, latest message,
eligibility, opt-in, archive and block state after generation and at send authorization.

Main's deterministic drafting classifies the latest inbound body in isolation.
It can repeat a model/Android question already answered in earlier messages and
mistake an observed router outage for planned maintenance. PR41 adds ordered
unanswered-cluster context and precise ordering; this branch additionally removes
bare router/Wi-Fi terms as outage evidence and rejects ambiguous model designations
such as an Android version without a phone model. Mixed intents preserve the
current unanswered issue instead of reviving an already answered historical issue.

The authenticated native regression exposed another overbroad check: the safety
layer rejected an ordinary phone-model acknowledgment as internal model disclosure.
Internal AI machinery is now identified by context; hardware model facts remain
valid, while AI/model-version/prompt/provider disclosures remain blocked.

Luna receives current transcript, unanswered IDs, all current tenant policy entries,
and bounded allowlisted evidence. Classification is a routing hint, not a knowledge
filter. Prior persisted transcript is not merged into this model request. Draft
generation and a separate tone-review/revision phase produce strict structured data;
operator text remains editable. Output types, size, source IDs, URLs, sensitive
claims and tone checks are validated. Citation membership is a structural check,
not proof that every sentence is semantically correct; human review remains required.

The UI makes no model call on thread open or scan. Suggest is explicit; repeat
clicks cannot duplicate its active request. Switching threads cancels/discards late
results. Editing during generation retains the operator's text and offers the
suggestion separately. Empty, failed, malformed and unavailable results retain
manual assistance with a truthful reason and retry. Review and Send reply remain
separate actions, with no automatic send or automatic retry of a provider write.

## Exact runtime knowledge and paths

| Path | Current main | Local Luna path |
| --- | --- | --- |
| `src/components/license-messaging.tsx` / `src/lib/bff-client.ts` | Suggest calls `/api/licenses/messaging/assist/draft` | Server advertises tenant-specific capability; explicit Suggest calls `/api/licenses/messaging/support-brain/runs` only when enabled; otherwise legacy path |
| `server/message-assist.mjs` | Hardcoded classifier and reply functions, `nodehub-policy-v1`; no Markdown skill or model | Retained fallback, including the additional router/model fixes |
| `server/support-brain.mjs` | Separate deterministic Support Brain/inbox-scan path, 14 inline `SUPPORT_POLICY_PACK` entries, `ccv-unetwork-policy-v1`; no supplied draft provider | Separate grounded run brain; deterministic safety checks and human-review route retained |
| `server/support-knowledge.mjs` | Absent | Imports the full runtime skill JSON and secondary index; adds a citation descriptor for the full skill |
| `support/knowledge/unetwork-ccv-support.md` | Absent | Complete original user-authored skill, frontmatter version 1.1, plus dated runtime/tone/privacy amendments |
| `support/knowledge/runtime-skill.json` | Absent | Full Markdown text supplied in the instructions of every draft and tone request; version `ccv-support-skill-2026-10-02-v1.1`; retained Library provenance |
| `support/knowledge/ccv-2026-09-29.json` | Absent | PR30's 15-entry secondary index; full revised skill amendments take precedence |
| `support/knowledge/manifest.json` | Absent | Explicit authority, source identity, import/access limitations and disabled example retrieval |
| `.agents`, `AGENTS.md`, PR design docs | Development instructions, not customer prompt knowledge | Still development instructions; not silently included in model input |
| UNO support extension project | Not inherited by NodeHub | Authorized local workflow reference only; no ChatGPT project memory, real support examples or extension corpus automatically transmitted |

The original Library source is `libfile_4a909e3838808191b7ed81c80715e471`, backing
`file_000000004a8081fd8241dfe0d0c52d31`, filename `unetwork_ccv_support_skill(1).md`,
version ID null/current version 0, 713 lines and 22,002 bytes. All lines were read
through Library. The supported original-file transfer reached a Windows
`AttributeError: module 'os' has no attribute 'setxattr'`; the derivative was authored
from that full read and does not claim original-file byte materialization. Tests
reconstruct the retained original lines and byte length. The original Library file
is unchanged. A separate revised-file save is requested through the Library helper.

The full skill preserves U-Grid, KYC, Scout/Runner/ScoutQuest, reward split, bonus,
license/device and reply-macro sections. Amendments require appropriate engagement,
sympathy, natural spoken English and personable care, then a separate tone review.
They distinguish UNO owner rewards from total rewards and ULO earnings; estimates
require verified totals, split, unit and period. Missing data stays unknown. The
default 55% ULO / 45% CCV guidance is not proof of this customer's actual lease.
Historical U-Grid calibration statements/macros are explicitly dated, not current
account facts. Approved reference links remain; current availability and eligibility
are unverified. One license per device is grounded in this authored skill, while
availability of a second license and device compatibility require verification.

## NodeHub evidence, history limits and freshness

`server/live-data.mjs:readOwnedMessagingTarget` performs uncached authenticated
provider reads through `readSource`. It proves exact license ownership via
`licenses.ids` + a one-license `licenses.list` selector; checks the active lease,
conversation/participant and `messaging.eligibility`; selected historical threads
are bound independently before being read. The inventory search cache is not used
by this exact messaging-target reader. The conversation read asks for up to 100
messages and checks sender identity. Generation reloads that target and conversation
after the provider returns. A changed session is checked before request work and
again after durable flush, before the successful response is released.

Main's Suggest metadata keeps the latest eight messages, but classification and
reply prose primarily use the latest inbound body. Main's separate Support Brain
normalizes up to 16 recent bodies, each limited to 1,200 characters. Luna takes the
latest **16** current bodies, each 1,200 characters; summary max 12,000 characters;
up to 12 evidence entries; up to 24 policy entries (currently 16); **zero examples**.
More than 16 unanswered messages, ambiguous cross-participant timestamp ties, or
partial history without an owner-response boundary fail safely rather than guessing.
Omitted older history is marked partial. Nanosecond timestamp precision is retained;
IDs do not establish causal order across participants. An already answered thread
does not call the model. Request input plus full skill is capped at 64,000 characters
on each phase (with fixed schema/instruction overhead); oversized input is unavailable.

Current live target supplies license ID, alias, lease ID/start/end, eligibility,
bound/leased, flagged, attested, online, unwindowed uptime and device name. Binding
IDs stay server-side except the verified license ID, which the model needs to avoid
asking for it again. Alias is used by legacy UI/prose; it is not a separate Luna
packet field. The Luna evidence projection can currently supply:

- `leaseState`, `boundState`, `attestationState`, `deviceState`;
- `accountState` (messaging eligibility), `onlineState`, `providerFlag`;
- `leaseWindow` and `leaseEndAt`, when available.

Evidence records carry citation `id`, `key`, `value`, `source`, `readAt`,
`observedAt`, and `measurementWindow`. `readAt` is server completion time of the
uncached read. Device/provider measurement `observedAt` remains null unless explicitly
reported. Online status is a current read, not a historical uptime percentage.
Unwindowed inventory uptime is omitted from Luna; `uptimeWindow` is currently absent.
The generic evidence helper also supports `lastCheckIn`, `rewardWindows`,
`pendingRewards`, `taskState`, `withdrawalStatus`, `withdrawalReference` and
`offerEligibility`, but this live messaging projection **does not supply them**.
This implementation does not yet fetch daily statistics or customer reward data to
calculate ULO earnings. Lease `sharePercentage` is not transmitted as a reward split
without validated role semantics. No value is invented or coerced to zero.

## Exact external transmission and privacy boundary

The sole Luna destination is OpenAI `https://api.openai.com/v1/responses`, model
identifier **`gpt-6-luna`**, `reasoning.effort=low`, `store=false`, no tools, no
background request, no previous-response ID and no model-side conversation memory.
The model ID and Responses/structured-output support are publicly verified, not
verified for the user's specific API project. Draft then tone-review use at most
two requests per run, shared 30-second timeout, 2,200 output tokens per phase,
and no automatic retries. The tone phase additionally contains the initial
structured result, including draft, citations, missing facts and tone booleans.

Both phases receive the complete revised support skill and policy index plus:

- `version`, `roleBoundaries`, `classification`, `historyPartial`;
- `latestMessage` body, sent time and role; `verifiedLicenseId`; `unknownFacts`;
- `transcript`: provider message ID, operator/ULO role, body and sent time;
- `unansweredMessageIds`, optional operator `guidance` (max 500 chars; UI currently omits it);
- `context`: issue history, troubleshooting text, prior operator commitments,
  source message IDs/roles/categories/times, escalation status and unresolved issue;
- allowlisted `policies` with ID/version/category/authority/content/times;
- allowlisted evidence described above; `examples=[]`.

Tenant, subject, wallet, participant, lease and conversation IDs, access/refresh
tokens, provider credentials and all other licenses are not packet fields. Customer
email (except official support address), labelled credentials/OTP/seed phrases,
common OpenAI-key/Bearer-token patterns and hexadecimal wallet addresses are
redacted in bounded text. This is **not complete anonymization**: arbitrary names,
phone numbers, locations and other personal information inside customer/operator
free text may remain. The verified license ID and provider message IDs are transmitted.
Customer-data approval must cover those facts and support-policy content explicitly.

Luna does not inherit a configured TypeSafe/Jev destination. Its separate decision
layer retains deterministic safety and marks optional remote judgment unavailable,
requiring human review. Existing legacy judgment configuration remains separate.
No real CCV support examples are retrieved or transmitted. `store=false` does not
itself guarantee zero provider retention; confirm the API project's actual retention
and regional settings before consenting. NodeHub run/context/draft storage contains
redacted support content in D1, not model API keys; this new schema does not add
application encryption or a new retention policy for support content.

## Minimal activation and publication plan

1. Review the local diff and select a publication revision. With approval, publish
   a separate draft PR; leave PR41 unchanged. Run the required official Code Review
   on that PR and resolve findings, then re-run relevant verification on its final SHA.
   Merge/deployment remains a separate approval; main automatically deploys through
   the Cloudflare workflow, not a Vercel or manual production publish.
2. Review `migrations/0016_support_runs.sql`. It creates `support_runs` with tenant/run
   identity, a unique tenant/scope/idempotency key, payload constraint and conversation
   index. It does not alter scan items or activate delivery. It was replayed locally
   on real SQLite; staging/production D1 application is a separate reviewed action
   because the deploy workflow does not apply migrations. Existing DB/storage-key
   bindings remain required. No remote migration has been applied.
3. For one approved tenant, approve the exact OpenAI transmission packet above,
   provider retention/region and bounded test cost. Do not reuse permission to read
   real CCV examples as permission to send them to a model. Default external examples
   and external judges stay disabled.
4. An authorized operator supplies a restricted API-project credential directly
   through Cloudflare Worker Secrets (`OPENAI_API_KEY`) using its secure input flow.
   Never paste a secret into chat, source, `.env`, `wrangler.jsonc`, or logs. No secret
   was inspected or configured here. Verify that project's access to `gpt-6-luna`
   and available billing using read-only model/project checks before any paid probe.
5. Initially authorize **10 synthetic support drafts**, at most 20 Responses requests,
   a **US$1 test budget**, and `SUPPORT_ASSIST_MAX_DAILY_RUNS=10`. This is a proposed
   budget, not authorization already granted or a hard USD limiter. Local atomic D1
   reservations bound runs per tenant/day, including failed runs; duplicates reuse
   their reservation. Provider/project usage controls and observed usage are needed
   for a real spending limit. No paid calls have occurred.
6. After the synthetic probe and approved customer-context acceptance, set only
   `SUPPORT_ASSIST_ENABLED=1`, exact `SUPPORT_ASSIST_TENANT_ID`,
   `SUPPORT_ASSIST_DATA_CONSENT=approved`, `SUPPORT_ASSIST_BUDGET_APPROVED=1`, and the
   daily run limit in the approved server environment. Missing consent, budget or key
   produces a distinct truthful unavailable state. Do not change messaging delivery
   activation flags: existing provider acceptance, idempotency, ownership and human
   confirmation gates still determine whether a reviewed reply can be sent.
7. Acceptance must include the approved real thread, record provenance and usage,
   and prove no live send. Rollback is `SUPPORT_ASSIST_ENABLED=0`, which returns
   Suggest to deterministic assistance without dropping tables or changing PR41.

The official model page lists Standard input **US$0.10 / million tokens**, output
**US$0.50 / million**. With about 16k input tokens per phase and 4,400 combined output
tokens, a two-phase draft is approximately **US$0.0054** before extra tone input,
fixed schema overhead, account-specific processing and any regional premium. A
rough English-text estimate is **under US$0.01 per ordinary draft**; this is not
a measured bill or worst-case guarantee. Ten drafts are roughly US$0.10 at that
estimate, inside the proposed US$1 test budget. Tokens are not characters; validate
actual provider usage during the approved probe. Pricing and model support checked
2026-10-02: [official GPT-6 Luna model page](https://developers.openai.com/api/docs/models/gpt-6-luna).

## Verification and evidence

Raw check logs and screenshots live in the consumer PC workspace `../evidence/`
and `artifacts/luna-support/`. The browser test uses synthetic customer content,
actual local BFF/Vite and Microsoft Edge; all external destinations and sends are
blocked. It covers 375, 768, 1280 and 1440 pixel widths, flagged readable follow-up,
repeat Suggest, thread switching while pending, preserved edits, empty/error/retry,
malformed draft, copy feedback and separate send review. The confirmation-panel
render uses a synthetic preview response; no confirm request is allowed. Screenshots
were inspected as actual pixels on this PC, not merely generated or described.

The original required image retains Library identity
`libfile_43dae3c8473081919d67dd7c8db0bc10`, backing
`file_000000001f908230a33c352eb6b5bea4`, filename
`image(20261001-150732).png`, version 0. Consumer-local supported materialization
was blocked by the Windows metadata helper. Parent viewed the original; local QA
uses sanitized reproductions. This work does not claim an actual-pixel comparison
to that original image on the PC or live production model acceptance.

Final exact counts, commit identity, baseline comparisons and Library save outcomes
are recorded in the completion receipt supplied with this packet. Independent
portability changes used to validate Windows execution are isolated in a separate
verification branch and are not included in the publication diff.
