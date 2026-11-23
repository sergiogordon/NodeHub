# Suggested reply review corrections

The independent review of `5af70cd` reproduced seven gaps. This correction
keeps PR40's editable flagged drafts, Needs reply workflow, copy, saved edits,
retry and exact-message review/confirmation. The engine remains
`nodehub-policy-v1`; no external model, delivery gate or account feature was
enabled.

| Finding | Cause and correction | Regression |
| --- | --- | --- |
| P1 expired Worker response | The draft was serialized before the final D1 usage/audit flush. Successful draft/batch responses now wait for that flush, then synchronously verify the same session, browser/token expiry and tenant binding before publication. The guard queues no writes. | `message-assist-worker.test.mjs`: draft/batch × browser/access expiry during the final usage write; 401 without draft data, browser expiry remains denied, access expiry can refresh on the next request. `wallet-session.test.mjs`: revoked/replaced/expired sessions fail without persistence. |
| P2 inferred app/network checks | Message matching could invent completed/current checks. Router/offline replies now always ask for current app/network verification; the fact parser and inferred acknowledgements are removed. | Direct positive, negated, uncertain, assumed, historical, question and later-correction cases in `message-assist.test.mjs`, plus rendered router fixtures. |
| P2 SET UP/RAM reward paragraph | Ordinary phrasal “up” and a nearby hardware “amount” were interpreted as a token question. Phrasal uses are excluded; amount needs direct UP denomination and other financial context remains supported. | Uppercase RAM/setup, ordinary app-up/balance wording and genuine UP balance/price/denomination questions. |
| P2 facts from an old phone | Device facts pooled all recent inbound messages, including answered issues. Facts now belong to the current unanswered issue; prior facts carry only through a requested, bounded device follow-up. | A resolved Samsung/Android setup followed by an unknown different phone asks for that phone's details; a requested Android-only follow-up retains the model already supplied. |
| P2 revived answered credential request | Any labeled model/Android answer inherited the previous inbound issue, regardless of the owner's reply. Carrying context now requires an actual device-detail request and rejects resolved/closed/new-issue boundaries or another device. | A closed credential request followed by unrelated device details produces ordinary assistance. A related requested follow-up still retains sensitive review and incomplete-context holds. |
| P2 split account-change request | Newlines between unanswered messages interrupted the action/object safety rule. Safety classification now normalizes whitespace across the whole bounded unanswered cluster. | “Please extend” / “my lease”, single-message line breaks and rendered split-message review. |
| P2 SupportBrain precision | Normalization rounded provider timestamps to milliseconds, then summary sorting rounded again. Message timestamps retain their original precision; normalization, summary, latest-message selection and provenance use the shared chronological ordering. | Reversed-ID/reversed-array microsecond messages and a timezone offset select the newer router issue through real `createSupportBrain().prepare`. Input is unchanged. |

Verification used Node 24.21.0 and synthetic provider data. The affected
messaging/support set passes **80/80**. Full server/storage tests on this bare
Windows branch pass **1,144/1,155**, with precisely the same **11** failures as
unchanged main (`1,108/1,119`). No new failure is introduced. The separately
reviewed Windows portability overlay passes the complete `npm run verify`:
**1,163/1,163** server/storage and **127/127** CI tests, zero skips, cancellations
or failures; provider integration **12/12**; lint, TypeScript/build,
contract/secret/client/bundle audits and anonymous read-only canaries pass.
Production dependency audit reports **0 vulnerabilities**; Worker dry-run passes.
The portability changes stay outside this reply branch.

The rendered browser suite passes **104/104**, zero browser exceptions, at
375/768/1280/1440. The same expanded suite on the reviewed implementation has
the five visible findings at each width: **84 passing, 20 expected failures**.
Additional 1280-pixel baseline capture preserves a screenshot for each finding.
Actual local before/after pixels were inspected, including corrected negative
router screenshots at every width, the new-phone flow and split-request hold.
All browser delivery responses are simulated and external requests are blocked.
Reports and screenshots are retained in the task's review-corrections evidence.

Remote main was rechecked at `7ecd3ff9b816dbb3ebccccaba9166bf24f73f226`.
PR30 remains open, draft and unmerged at
`7e573238a11db8b0d7535cd29d4cab8f4e0e12a1`. Live native-model acceptance is
separate work requiring its reviewed server credential/configuration, data
handling approval, additive migration and staged deployment; this correction
requires none of those. Repository knowledge still does not establish a
one-license-per-device entitlement, so drafts ask for the intended device and
defer compatibility/activation to Unetwork.

No push, PR, main merge, deployment, migration, customer message, claim approval
or financial action was performed. Parent approval and independent re-review
remain before publication. The original Library screenshot transfer and
deliverable upload limitations are reported in the evidence handoff; local
fixture checks are not customer or deployed acceptance.

## Subsequent false-confirmation correction

Re-review found one remaining P2: “cannot remain open/stay connected” and
“Is the app open and connected to Wi-Fi?” still became confirmed checks. The
clause splitter discarded question punctuation and failed to carry inability
or question modality across joined checks. Sentence punctuation is now retained
before clause evaluation. Questions, inability, instructions, uncertainty and
historical wording cannot confirm completed checks. This uncertainty applies
to the joined checks in that sentence; a later clear positive sentence can
confirm them. When uncertain, the draft omits the acknowledgement and retains
the app/network checks. Ordinary positive statements remain acknowledged.

Two new policy tests cover cannot/can't/curly-apostrophe contractions, unable,
questions with/without question marks, declarative questions, requests,
instructions, uncertainty, past status, positive assertions/fragments and
later corrections. The browser suite adds both exact reviewer examples at
every required width. Affected tests pass **82/82**; rendered checks pass
**112/112**, no browser exceptions. Full verification with the same separate
Windows overlay passes **1,165/1,165** server/storage, **127/127** CI and
**12/12** provider checks, zero failures, skips or cancellations; all other
verify gates pass. This change is confined to troubleshooting fact evaluation,
regressions and evidence. Classification, editable flagged drafts, sensitive
review, authorization and send confirmation are unchanged.

## Final router policy

Further review found that qualifiers such as “probably”, “possibly”, “I assume”
and “Yesterday I kept” could still become false current confirmations. Extending
a language blacklist cannot establish current facts. The router/offline path
therefore removes the fact parser and all inferred “Thanks for confirming”
acknowledgements. Every such draft asks: “Check whether the Unetwork app is open
now. Check whether the device is connected to the network now.” This deliberately
retains the current check even when the customer already mentioned it.

The original observed-router-versus-planned-maintenance classification and
verified provider evidence remain. Device/model/version follow-ups, bounded
issue relevance, precise ordering, sensitive holds, final durable authorization
and reviewed sending are unaffected. Tests cover direct positives, negation,
uncertainty, assumptions, historical statements, questions and later corrections.
No natural-language fact certainty is claimed. This final policy supersedes the
earlier sentence/qualifier extraction described above. Final verification stays
local under the no-live-calls instruction.

Final local verification: affected tests **82/82**, browser **124/124** at
375/768/1280/1440 with no exceptions, server/storage **1,165/1,165**, CI
**127/127** and synthetic provider checks **12/12** with the separate Windows
overlay; zero failures, cancellations or skips. Lint, TypeScript/build and
contract/secret/client/bundle audits pass. Live canaries, registry audits and
production acceptance were not run in this pass.
