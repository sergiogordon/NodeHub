# NodeHub suggested replies: implementation and activation packet

Prepared 2026-10-02. This describes local work, not a deployed or paid-model acceptance result.

## Verified revision and scope

Verified main is `53c703516073c0d1dffbd6e5cc6bf241b1935ef1`, including merged PR42 head `2e62147e16dc040ac65d53f7c749343b9fde9017`. Parent confirmed deployment workflow 37019481666 passed. Local branch `codex/luna-pilot-ready-20261002` rebases the cumulative PR41 plus Luna changes onto that exact main. The only rebase conflict was wallet-session exports: both `currentSession` and `assertCurrentSession` are retained, as are PR42 absolute session expiry/refresh/revocation and PR41 final-response guards.

PR40's flagged editable assistance is already on main. PR41 remains draft/open and unmerged at `04ab25d141c5eacdc6bbae83e136ce6e2ae3588a`; its original branch and remote PR are unchanged. This cumulative branch also fixes the two additional healthy-Wi-Fi and incomplete-phone-model regressions. PR30 remains draft/open, unmerged at `7e573238a11db8b0d7535cd29d4cab8f4e0e12a1`; only selected local concepts were integrated, without merging or activation. PR39 remains draft/open at `b1aeaff00dcece235f719398224e20951cc52914`, reserving `0016_license_pass_definitions.sql`; support runs are renumbered to additive `0017_support_runs.sql`.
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
| `support/knowledge/unetwork-ccv-support.md` | Absent | Complete original user-authored skill, frontmatter version 1.3, plus dated runtime/tone/privacy amendments |
| `support/knowledge/runtime-skill.json` | Absent | Full Markdown text supplied in the instructions of every draft and tone request; version `ccv-support-skill-2026-10-02-v1.3`; retained Library provenance |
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

Luna uses the authoritative **last 48 hours**, with exact UTC `startAt`/`endAt`, all verified messages in that window up to 100 messages and 5,000 characters per body. It never silently takes a 16-message tail or imports an older stored summary/commitment. The verified provider contract exposes only latest `p_take=100`, with no captured cursor. If `hasMore` is true or unreported and the oldest returned message is inside the window, generation holds with `SUPPORT_WINDOW_INCOMPLETE` and offers complete-conversation/manual review. More than 100 messages, invalid/future messages, ambiguous participant ordering, an individual oversized body or transcript JSON over 60,000 characters hold safely. An already answered or entirely older thread does not call the model. Nanosecond ordering is retained. Redacted summary is bounded at 12,000 characters; evidence at 12 entries; policy index at 24 (currently 16); **zero examples**. Each complete request plus full skill is capped at 64,000 characters and 96,000 UTF-8 bytes; exact input-token preflight must return at most 128,000 tokens before either generation phase.

Current selected-target evidence supplies lease/binding/attestation/device/eligibility/online/provider-flag/lease-window facts. License, lease, participant, conversation and provider message IDs stay server-side: `licenseIdKnown=true` and local m1/m2 labels replace structured identifiers. The target and source ownership are rechecked uncached before scoped extra reads; identity mismatches fail closed, not unknown.

`readOwnedSupportData` adds these **actual authorized reads** without new scopes or endpoints:

| Read | Populated view | Role/window limits | Outbound to Luna |
| --- | --- | --- | --- |
| `statistics.license-daily` / `statistics_license_daily` | Selected-license dated uptime, `rewardMicros`, allocation count, recorded task categories | Authenticated UNO license view; UTC calendar dates intersecting 48h (up to three days), current day partial; no verified participant/lease attribution or total/ULO reward role | Yes, minimized records with source, scope, read time and calendar measurement window |
| `kyc.status` / `kyc_get_status` | Minimal enum status, verified/blocked booleans, provider update/verification timestamps | Signed-in UNO **owner** account only; personal identity fields and failure text stripped | **No**, operator view only |
| `rewards.withdrawals` / `rewards_get_withdrawals` | Latest 20 amounts in reward units, request/completion/failure timestamps and derived pending/completed/failed status | Signed-in UNO **owner** account only; bounded history, not a selected-license or ULO balance; IDs/wallets/quotes/metadata stripped | **No**, operator view only |

All populated records show source and actual server read completion time. Provider measurement time is null unless explicitly supplied; a fresh read does not manufacture that timestamp. Failed optional reads are unknown. Empty rows are described as no returned records, not zero earnings or no tasks. No live provider data was fetched in this execution; wiring is verified with sanitized provider fixtures.

**Unsupported sources:** the current authorized contracts do not expose this ULO's earnings, KYC or withdrawals, or verified open task inventory. They remain structured unknowns (`NOT_EXPOSED_FOR_ULO`, `NO_VERIFIED_TASK_INVENTORY_READ`). License-day task buckets are recorded activity categories, never current task inventory. No new OAuth scopes, customer credentials, external transmission or account actions were added. No UNO owner value is reinterpreted as a customer value. `sharePercentage` remains excluded from model calculations; PR39 identifies it as UNO owner share, not ULO share.

## Exact external transmission and privacy boundary

The only external host is OpenAI `api.openai.com`: `/v1/responses/input_tokens` counts the exact input before each `/v1/responses` generation. The model
identifier **`gpt-6-luna`**, `reasoning.effort=low`, `store=false`, no tools, no
background request, no previous-response ID and no model-side conversation memory.
The model ID and Responses/structured-output support are publicly verified, not
verified for the user's specific API project. Draft then tone-review use at most
two generation requests plus two token-count requests per run, all within a shared 30-second timeout, 2,200 output tokens (including reasoning) per phase, Standard `service_tier=default`,
and no automatic retries. The tone phase additionally contains the initial
structured result, including draft, citations, missing facts and tone booleans.

Both phases receive the complete revised support skill and policy index plus:

- `version`, `roleBoundaries`, `classification`, `historyPartial=false`, authoritative `historyWindow` (48 hours/start/end);
- `latestMessage` body, sent time and role; `licenseIdKnown` boolean; `unknownFacts`;
- `transcript`: local message label (m1, m2...), operator/ULO role, body and sent time;
- `unansweredMessageIds`, optional operator `guidance` (max 500 chars; UI currently omits it);
- `context`: issue history, troubleshooting text, prior operator commitments,
  local source message labels/roles/categories/times, escalation status and unresolved issue;
- allowlisted `policies` with ID/version/category/authority/content/times;
- allowlisted evidence described above; `supportData` contains selected-license daily rows with their role/window metadata and four explicit ULO unknowns plus the ownership note; **no owner KYC or withdrawal values**; `examples=[]`.

Tenant, subject, wallet, participant, lease, license, conversation and provider message IDs are not structured outbound fields. Known binding identifiers of at least eight characters are also replaced when embedded in packet text; short IDs are not globally replaced because that could corrupt ordinary language. Labelled license-ID text is redacted separately. Access/refresh tokens, provider credentials and all other licenses are not packet fields. Recognized emails (except official support), labelled credential/OTP/seed values, common API-key/Bearer patterns, hexadecimal wallets, labelled personal names/phone numbers/home or postal addresses, international phone-like numbers and arbitrary customer URLs are redacted. Only exact authored support destinations are retained; links with private query/fragment/path data are removed.

This is **not complete anonymization**. Unlabelled names, domestic phone-like numbers, locations, custom device names, short embedded identifiers, other personal information and unfamiliar secret formats may remain in bounded customer/operator text. Original support knowledge includes its authored brand/signature and approved support address/links. Data-use approval must cover that remaining free text and policy content, and the two input-token preflight requests as well as generation. Full original examples and cross-conversation retrieval remain disabled.
Luna does not inherit a configured TypeSafe/Jev destination. Its separate decision
layer retains deterministic safety and marks optional remote judgment unavailable,
requiring human review. Existing legacy judgment configuration remains separate.
No real CCV support examples are retrieved or transmitted. `store=false` does not
itself guarantee zero provider retention; confirm the API project's actual retention
and regional settings before consenting. Native support-run payloads (drafts, final
replies, provenance and operator-only facts) use the shared Cloudflare AES-256-GCM
envelope with a purpose-derived key from the existing storage secret. Tenant, run,
scope, idempotency key, target and timestamps are authenticated as row identity.
Every write gets a fresh nonce; reads fail closed for plaintext, tampered or
wrong-key records. Native intermediate context/drafts stay in request-local memory
and do not write duplicate plaintext into the legacy brain tables. Those existing
legacy tables and their separate legacy path are unchanged by this integration.
Routing identifiers and timestamps remain queryable index columns; customer
text, model provenance and operator-only fact values stay inside the envelope.
No new retention policy or storage credential is introduced. This pre-release
schema has not been remotely applied; if a staging prototype already has plaintext
support-run rows, a separately reviewed encryption backfill is required before
activation. Never delete reservations or accept plaintext as a fallback.

## Minimal activation and publication plan

Native paid assistance requires the encrypted D1 store. A Node rollback or local
profile without D1 refuses `SUPPORT_ASSIST_ENABLED=1` at startup with
`SUPPORT_RUN_DURABLE_STORAGE_REQUIRED`, before any provider request. Memory-only
storage remains available for default-off legacy assistance and synthetic fixtures;
it cannot reset or bypass a paid pilot's cumulative reservations.
Default-off D1 deployments do not hydrate the new support-run table; the legacy
dashboard can run before the separately approved 0017 migration. Enabling native
assistance requires that migration first; missing schema is never a memory fallback.

Support creation has a separate four-minute client deadline for ownership/provider
preflight, the bounded 30-second model pipeline, final authorization and durable
writes; reviewed send commands keep their existing timeout. A timed-out or lost
response may leave server work running. The browser retains that attempt's random
idempotency key until a terminal result, including in-progress replies, navigation
and same-tab reload. Session storage contains only an opaque scope hash and the
request key, not customer text or credentials. Retry retrieves the original durable
reservation and does not automatically launch another paid run. If session storage
is blocked, memory still covers navigation/retry; reload recovery is unavailable.
An interrupted run becomes a terminal unavailable result rather than remaining
pending indefinitely. Each durable claim has a five-minute lease. Session,
ownership or provider errors after reservation persist terminal failure before
returning the error; a Worker interruption is terminated on a same-key retry or
authorized read after lease expiry. Encrypted compare-and-swap completion prevents
a late original request from resurrecting a failed run or overwriting the winning
terminal result. This never launches another model call, refunds or deletes the
reservation. Manual review remains available, and an administrator can inspect the
reserved run. There is no automatic generation retry.

Approval for copying rechecks the current eligibility, both opt-ins, archive and
both participant blocks, plus target binding and latest-message identity. It checks
again at the persistence step and for the copied receipt. A readable provider flag
alone does not revoke editable assistance. Actual restrictions prevent approval;
operator rejection remains available. Send authorization keeps its own checks.

Both model phases require source coverage computed by the server. Every substantive
reply span, question and instruction must be covered by exact verbatim draft excerpts
with nonempty supplied source IDs; cited policies must also appear in usedPolicyIds.
Only a closed set of greetings, thanks, sympathy and the sign-off may be uncited.
Local transcript IDs support customer reports/questions; examples cannot establish
facts. General policies or customer reports cannot establish current ULO account
status, for which this pilot has no evidence. Missing or partial support produces
MODEL_UNGROUNDED_CLAIM and a manual-review alternative. This verifies coverage and
source scope, not arbitrary semantic entailment of a paraphrase; human review is
still required, and real model quality remains unvalidated until an approved probe.

1. **Published cumulative draft:** [PR43](https://github.com/sergiogordon/unetwork-uno-dashboard/pull/43) is published with parent approval against verified main `53c7035`, including the unmerged PR41 corrections and follow-up fixes. PR41 remains open and unchanged; the parent decides whether to supersede it. PR42 is already included via main and is not a stack dependency. If PR41 lands first, refresh this branch against main, reconcile overlap and repeat verification. Official Code Review findings are corrected and re-reviewed on the exact published head with exact-head CI. No merge, auto-merge or deployment is authorized by draft publication.
2. Review `migrations/0017_support_runs.sql`. PR39's 0016 is reserved, not copied into the executable migrations directory. A pinned **test-only** PR39 migration in `server/fixtures/reserved-pr39/` proves the combined 0001â€“0015 â†’ PR39 0016 â†’ support 0017 replay with existing records, and also proves later PR39 application after standalone support 0017. Runtime/CLI do not load that fixture. The support migration creates only tenant-bound runs/idempotency/payload constraints and indexes; it does not activate scans or delivery. Review the actual remote migration inventory before applying anything, and repeat the collision check if PR39 changes. The deployment workflow does not apply migrations; approved staging/production D1 application remains separate. Existing DB/storage-key bindings remain required.
3. For one approved tenant, approve the exact OpenAI transmission packet above,
   provider retention/region and bounded test cost. Do not reuse permission to read
   real CCV examples as permission to send them to a model. Default external examples
   and external judges stay disabled.
4. An authorized operator supplies a restricted API-project credential directly
   through Cloudflare Worker Secrets (`OPENAI_API_KEY`) using its secure input flow.
   Never paste a secret into chat, source, `.env`, `wrangler.jsonc`, or logs. No secret
   was inspected or configured here. Verify that project's access to `gpt-6-luna`
   and available billing using read-only model/project checks before any paid probe.
5. Request a bounded synthetic pilot of **10 total tenant runs**, at most **20 generation and 20 input-token-count requests**, within an approved **US$1 reservation envelope**. Fixed cumulative D1 insert predicates enforce ten across days/isolate restarts; errors, no-reply/pre-call holds and pre-pilot rows consume slots. No automatic refunds, resets or env override exist. Duplicates reuse their durable slot. Each run records a conservative US$0.10 reservation, with at most two 128,000-input / 2,200-output-token generation requests, 96,000-byte complete request cap and no retries. Observed input/output/cache-write/cached/reasoning usage is retained as a redacted operator receipt. Unknown/invalid usage stops further generation and preserves the reservation. The daily limit is additional (1â€“10), never a way to expand the cumulative cap. A new pilot requires a reviewed budget change; do not delete rows to reset the cap. No paid calls occurred.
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

The per-run envelope bounds this component, not unrelated API-key/project usage or an arbitrary future tariff. Under the current Standard tariff, even charging all input at the higher cache-write rate and a 10% regional premium, each maximum two-phase support run costs at most US$0.03762. The platform-funded D1 ledger separately caps all controlled deployment usage at $25 in reserved envelopes per UTC month. This is a hard reservation ceiling, not a measured invoice or a limit on unrelated project usage, taxes, or provider account spend. Verify the actual project tariff/tier and that token-count preflight has no additional charge before activation; any discrepancy blocks the proposed budget acceptance. Use a restricted project credential and reconcile measured usage after the approved probe.

Public protocol/pricing rechecked 2026-10-19: [GPT-6 Luna model](https://developers.openai.com/api/docs/models/gpt-6-luna), [exact input-token count fields](https://developers.openai.com/api/reference/ruby/resources/responses/subresources/input_tokens/methods/count), [Standard service tier and output cap](https://developers.openai.com/api/reference/ruby/resources/responses/methods/create), [OpenAI per-run controller guidance](https://developers.openai.com/cookbook/articles/per_run_spending_controller_responses_api). Provider/project access, latency and real model quality still require the separately approved no-send live probe.
## Current plan quota boundary (2026-10-19)

The account-plan AI-run allowance is Free 10, Starter 50 and Pro 125 runs per UTC
month. A legacy stored `operator` plan resolves to Starter. Paid plans receive
their allowance only while the subscription is active or trialing; other paid
subscription states resolve to Free. OpenAI-backed platform-funded requests
reserve US$0.10 and BYOK requests reserve US$0 while both consume one tenant-wide
monthly run. A shared D1 predicate also caps all platform-funded OpenAI runs at
US$25 per deployment per UTC month (250 full run envelopes); BYOK does not use
that budget. The durable D1 receipt is created before provider egress; failed,
dispatched, and ambiguous attempts remain counted, while a known pre-dispatch
failure can release its reservation. The support-run daily ceiling
matches the effective plan allowance, while the legacy owner pilot keeps its
10-per-day ceiling and separate cumulative 10-run allowance (50 for the reviewed
CCV exception). The old `SUPPORT_ASSIST_MAX_DAILY_RUNS` knob applies only to that
legacy pilot path.

The platform-funded OpenAI boundary is limited to the configured support tenant's
support runs, brain drafts, and scheduled ULO drafts. Customer visual extraction
and community generation use BYOK and share the tenant run allowance without
using the platform budget.
The explicitly consented Google Cloud Vision OCR pilot remains a separate,
independently capped capability: at most 100 OCR units and US$0.15 per tenant and
globally, for its single approved tenant, with terms expiring 2026-11-05. It has
no general plan allowance and does not use the flat US$0.10 model-run reservation,
which would understate the maximum multi-page OCR request. Production remains
fail-closed until additive migration `0046_ai_run_reservations.sql` is applied;
no remote migration or production configuration change is part of this code work.

## Verification and evidence

Raw check logs and screenshots live in the consumer PC workspace `../evidence/`
and `artifacts/luna-support/`. The browser test uses synthetic customer content,
actual local BFF/Vite and Microsoft Edge; all external destinations and sends are
blocked. It verifies 48-hour context, source-scoped facts and manual alternatives for incomplete history. It covers 375, 768, 1280 and 1440 pixel widths, flagged readable follow-up,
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
