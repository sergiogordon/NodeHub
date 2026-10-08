# NodeHub core workspace UX review

This change improves Messages, Community Manager, Licenses, and Insights on top of PR 62, integrated through dependency `f02939e817f898262c93e77f65815685a335d255`. The focus is dependable navigation, preserved drafts, legible evidence, and smaller accessible interactions. It changes no production settings, delivery gates, migrations, permissions, or backend policy. Settings and Overview belong to a separate change.

## Page by page changes

| Page | Fixed | Why it matters |
| --- | --- | --- |
| Messages | Returning to the inbox restores the originating conversation/search control; broadcast mode receives focus and restores its opener on return. | Keyboard users keep their place instead of losing focus when a workspace disappears. |
| Messages | Conversation targets cannot switch during a busy operation; existing identity-scoped drafts and explicit send controls remain intact. | Prevents a navigation action during an active request from changing the apparent recipient. |
| Messages | Search results wrap beneath their input; narrow headers and long content fit; filters expose pressed state; search status is separated from its result list. | Makes search usable on phones and reduces excessive screen-reader announcements. |
| Messages | Short entry motion respects reduced motion; touch targets and focus presentation follow existing tokens. | Adds orientation without delaying input or introducing persistent animation. |
| Community Manager | Refreshing reviews preserves unsaved controls; switching views keeps the draft; explicit discard restores saved values. | Removes silent draft loss. Preparing previews remains blocked until controls are saved. |
| Community Manager | Failed initial reads have a retry action; empty recipient pages and invalid weekday selection explain the next step. | Operators can recover without a full reload or guessing why an action is disabled. |
| Community Manager | Removed review controls return focus to the queue heading; view changes and discard retain a logical focus target; repeated row actions name their recipient context. | Makes review and recipient workflows usable by keyboard and assistive technology. |
| Community Manager | Persistent progress is outside the busy results subtree; mobile rows wrap; restrained view entry motion is disabled for reduced motion. | Progress remains announceable during long checks and controls fit narrow screens. |
| Licenses | Search, status, sort, and reward-view changes reset the virtual list to its first matching row; shrunken lists clamp their window. | Fixes blank or displaced results after deeply scrolling a large inventory. |
| Licenses | Hidden selections are counted explicitly; clearing filters and clearing selection have distinct accessible names; truncated aliases expose their full label. | Makes bulk scope and long inventory labels easier to inspect. |
| Insights | Unknown rewards stay nullable throughout the frontend model. Exceptions display “Unavailable”; contributor rankings exclude unknown rewards and explicitly disclose the excluded count while retaining scan coverage. | Preserves the distinction between missing data and an actual zero reward. |
| Insights | All displays the exact signed total of returned daily records with record count and date span, explicitly without a lifetime-coverage claim. Missing, invalid, or repeated records withhold the total. | Gives the selector useful, honestly scoped information without inventing coverage or filling gaps with zero. |
| Insights | Explicit period choices survive URL serialization, hash changes, and browser history instead of 7D reverting to the inherited 30D context. | Keeps the analysis selector and visible evidence synchronized. |
| Insights | Hook order remains stable between network and overview views; findings identify their cross-window scope. | Prevents route-dependent hook failures and avoids implying every finding follows the selected period. |
| Insights | Evidence tables are keyboard-scrollable regions; search announces result counts rather than whole lists; links have larger targets; entry motion honors reduced motion. | Keeps evidence review navigable and quiet on assistive technology. |

## Prioritized findings

1. **Medium data correctness:** unknown Insights exception rewards appeared as zero. Fixed across the frontend evidence model and display; contributor rankings now explicitly disclose unavailable rows. Backend contracts remain unchanged.
2. **Medium interaction:** deep virtual-list scrolling persisted into new license queries/sorts. Fixed with view-keyed reset and clamping; no additional provider reads.
3. **Medium interaction:** Community review refresh silently discarded unsaved settings. Fixed with draft preservation and explicit discard.
4. **Medium accessibility:** message and review transitions removed the focused control. Fixed with logical focus restoration.
5. **Medium correctness:** Insights 7D selection serialized without its period and reverted to 30D. Fixed a page-local Insights URL helper to pin explicit choices; all 48 period/view/context round trips are tested. The shared URL builder remains unchanged.
6. **Low accessibility:** independent review found progress inside an `aria-busy` subtree. Fixed before final verification.

## Evidence and verification

All browser data is synthetic, using fresh local browser contexts and loopback fixture services. The historical before-screenshot baseline is exact PR 62 commit `32f5b2f45ed21eabb2a50302d56bfd4696784c02`, preserved in a detached checkout. Final after images and affected Insights workflows were rerun after integrating the updated PR 62 dependency. Community screenshots exercise unchanged page components; its parent dependency did not alter them. Screenshots and reports are local fixture evidence, not production acceptance.

The coverage matrix below records the final browser checks. Aggregate verification and revision metadata are recorded at the end.

## Deferred and boundaries

- Community delivery, generation/planning activation, publishing private knowledge, provider-backed operations, and production customer messaging remain disabled or unchanged. Cooldown, suppression, mute/stop, tenant/owner isolation, and idempotency are covered by existing policy tests; this PR does not change them.
- Community view state remains component-local. Leaving the page or reloading is not promised to preserve an unsaved controls draft. Cross-route persistence needs a separately scoped ownership/storage design.
- Native dialogs close immediately and restore focus. No delayed exit animation was added that could keep stale actions or focus traps alive.
- Browser checks simulate keyboard, touch viewport, and reduced motion. They do not replace a manual VoiceOver/NVDA session or real-device testing.
- Synthetic browser timing is measured under concurrent local checks and is not a production performance benchmark. No claim of a production speedup is made.
- No production write, merge, deployment, GitHub Actions rerun, or OCR/provider call is part of this change. CI capacity is unavailable until November 1; the commit uses `[skip ci]` and local results must not be represented as CI success.

Review guidance: repository AGENTS.md, the React best-practices skill, and the [current Web Interface Guidelines](https://raw.githubusercontent.com/vercel-labs/web-interface-guidelines/main/command.md).

## Screenshot comparisons

Selected screenshots are checked into this PR so the evidence is reviewable without running the fixture server. The full local matrix contains 82 captures: 48 resting-page captures for Messages, Licenses and Insights, plus 34 Community queue/settings/error captures. Capture matrices cover 375, 768, 1280 and 1440px in light and dark themes. These are separate from the focused workflow screenshots.

| Page and state | Before PR 62 baseline | After this change |
| --- | --- | --- |
| Messages phone, light | [Before](screenshots/before-messages-375-light.png) | [After](screenshots/after-messages-375-light.png) |
| Messages desktop, dark | [Before](screenshots/before-messages-1440-dark.png) | [After](screenshots/after-messages-1440-dark.png) |
| Community settings phone, light | [Before](screenshots/before-community-settings-375.png) | [After](screenshots/after-community-settings-375.png) |
| Community queue desktop, dark | [Before](screenshots/before-community-dark-1440.png) | [After](screenshots/after-community-dark-1440.png) |
| Community failed initial load | [Before](screenshots/before-community-error-375.png) | [After with retry](screenshots/after-community-error-375.png) |
| Licenses phone, light | [Before](screenshots/before-licenses-375-light.png) | [After](screenshots/after-licenses-375-light.png) |
| Licenses desktop, dark | [Before](screenshots/before-licenses-1440-dark.png) | [After](screenshots/after-licenses-1440-dark.png) |
| Insights phone, light | [Before](screenshots/before-insights-375-light.png) | [After](screenshots/after-insights-375-light.png) |
| Insights desktop, dark | [Before](screenshots/before-insights-1440-dark.png) | [After](screenshots/after-insights-1440-dark.png) |

[Keyboard-opened Insights evidence dialog](screenshots/insights-keyboard-evidence-375.png) demonstrates the focusable daily-record region. Resting screenshots cannot demonstrate draft safety, focus return, missing-value handling, or virtual-list reset; the workflow reports below record those checks.

## Tested scenarios and limits

| Surface | Evidence-backed scenarios | Result and remaining limits |
| --- | --- | --- |
| Shared visual matrix | Four widths, both themes, reduced-motion preference, touch-capable phone viewport, settled resting routes | [Visual coverage](reports/visual-coverage.json): no horizontal overflow or uncaught errors across 48 captures. Physical devices and screen-reader speech were not tested. |
| Messages | Draft retention after returning to inbox; keyboard focus restoration; search geometry and Escape; Enter does not send; four widths | [Workspace report](reports/messages-workspace.json): 16 checks passed, no page errors. [Full Messages safety report](reports/messages-full.json): 128 checks passed, zero failures and page errors. Covers thread/draft isolation, copy-only and send capability changes, exact edited sends, stale prepared drafts, repeated actions, failed/incomplete reads, long text, and narrow layouts. |
| Community Manager | Unsaved settings across views and refresh; explicit discard; initial error retry; queue approval focus; recipient context; muted/suppressed recipients; owner pause/resume; non-owner direct-route denial; reload/history; reduced-motion computed animation | [Final report](reports/community-after.json): 47 checks passed, no page errors. [Baseline provenance](reports/community-before-evidence.json) and [final matrix](reports/community-after-evidence.json). QA approval never enables delivery. Cancellation of a committed server mutation is not offered by this UI. |
| Licenses | 5,005 rows; cold load; repeated deep-scroll search/sort; preserved focus and selection; hidden-selection count; empty recovery; reward coverage; refresh progress; four widths | [Inventory report](reports/licenses.json): 104 checks passed, no overflow or page errors. 18 rows mounted for the large fixture. The list is virtualized rather than paginated. |
| Insights | Exact All total/provenance; 7D keyboard selection; touch view navigation; browser back/forward; keyboard evidence dialog, scroll-region focus and Escape restoration | [Workflow report](reports/insights-workflows.json): six checks passed, no page errors, 33 GET requests and zero writes. A fresh 1,000-license fixture with unknown rewards verifies excluded-count disclosure, withheld rankings, and unavailable exception values. Rendered unit tests additionally cover null/zero distinctions. |
| Arithmetic and routing | Signed bigint totals, gaps, duplicate/invalid/missing records; unknown/zero/signed ranking order; withheld incomplete totals; 48 explicit period/view/context round trips | Unit and rendered tests passed. No provider fields, financial rules, or backend aggregation contracts changed. |

Performance observations are local and synthetic: the Insights workflow used GET requests only, with no writes; detailed request paths and observed timings are in its report. The license fixture retained bounded rendering and index-backed search. These checks support interaction and request-scope claims, not production latency claims.

The shared navigation builder remains unchanged. A page-local Insights wrapper pins explicit period selections; a central serializer cleanup can be reviewed separately with the other worktree owners.


[Unknown-reward evidence on desktop](screenshots/insights-unknown-rewards-1440-light.png) and [dark phone layout](screenshots/insights-unknown-rewards-375-dark.png) show all 1,000 unavailable reward values explicitly disclosed. [All returned records](screenshots/insights-all-returned-375.png) shows its bounded provenance.

## Independent review

A separate Astra Medium reviewer checked the implementation and then the integrated diff against `f02939e817f898262c93e77f65815685a335d255`. Review found and resolved live-status suppression and the remaining unknown-to-zero ranking path. Final integration review confirmed dependency ancestry, unchanged Settings/Overview/backend/shared navigation scope, compatible controlled chart periods, and 67 passing targeted tests. No remaining review findings were reported. Physical screen-reader speech remains unverified.

## Verification and review status

`NODE_USE_ENV_PROXY=1 npm run verify` completed successfully after integrating dependency `f02939e817f898262c93e77f65815685a335d255`. It includes lint, TypeScript/build, 1,474 BFF/unit/render tests, 131 script tests, synthetic messaging-provider and account checks, contract audit, secret scan, client-artifact audit, public bundle audit, and public read-only canaries. Public audits require the execution environment's supported proxy path; no credential or access boundary was bypassed.

Final browser results: Messages 128 full workflow checks plus 16 focused workspace checks; Community Manager 47 checks; Licenses 104 checks; Insights six checks; all passed with no uncaught browser errors. Community baseline and after images each contain 17 captures; the other three pages have 24 before and 24 integrated after captures. Selected evidence is linked above.

The final integrated source was independently reviewed at `1e4cf44d53db6d9938092a82507d3ca32fec6046`. Subsequent evidence updates change test capture coverage and documentation only. The final commit is pinned in the draft PR handoff and verified again after that evidence commit.

CI is intentionally skipped using `[skip ci]`; local success is not a GitHub Actions success. This is a draft stacked on PR 62's branch, with no merge or deployment performed by this task.

To reproduce local browser evidence, provide a loopback fixture/demo server through `NODEHUB_TEST_URL`, a Playwright installation through `PLAYWRIGHT_MODULE`, and Chromium through `PLAYWRIGHT_EXECUTABLE` (the Python inventory harness uses `PLAYWRIGHT_CHROMIUM_EXECUTABLE`). Run `scripts/core-ux-visual-check.mjs` and `scripts/core-ux-insights-check.mjs`; the Messages and Community scripts start isolated synthetic harnesses themselves. Fixture storage resets unmount the prior composer before clearing browser storage so draft autosave cannot contaminate the next scenario.

Initial browser runs were superseded after development HMR interrupted long flows and a pending composer autosave repopulated storage during fixture reset. The harness now disables HMR, unmounts the composer, and asserts clean storage before each reset. The corrected full Messages run passed all 128 checks with zero failures; earlier timeout reports are not used as final acceptance evidence.
