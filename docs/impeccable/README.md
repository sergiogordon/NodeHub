# Impeccable UI review — October 24, 2026

This review was developed on `codex/nodehub-impeccable`, starting from commit `9c0b08225211330602baca9ce7e6a48d36f77999`. The captures below were made before publication to main; they do not establish deployment. The parallel `nodehub-performance` worktree and its backend edits were preserved.

## Setup

Official source: https://github.com/pbakaus/impeccable and https://impeccable.style/docs/hooks/ . The referenced post concerns trusting Codex hooks: https://x.com/impeccable_ai/status/2102921492132663322 . X's direct fetch returned 403; its text was retrieved through the FxTwitter API and checked against the official hook documentation.

Installed using `npx --yes impeccable@4.7.0 install --providers=codex --project --yes`. Release 4.7.0 was the npm release available during installation; the upstream main branch advertised unreleased 4.7.1. Engine version: 0.1.16, darwin-arm64. The pinned launcher is included; platform binaries are ignored and can be fetched by that launcher.

The skill and `.codex/hooks.json` are present both in this review checkout and at the active Codex workspace `/Users/serg/Documents/ChatGPT/Unetowk`. The workspace installation is what Codex's Unetwork project discovers. After the user's explicit approval, Settings → Hooks → Unetwork was visibly verified to show both “Checking UI changes” and “Design deep pass” enabled, without trust prompts. Screenshot: `artifacts/impeccable/hooks-enabled.png`.

The CLI doctor found no setup drift. This turn used explicit source detector scans; trust/enabled UI state is not evidence that an automatic hook fired during this already-running turn. Temporary diagnostic logging observed no automatic invocation and was removed. The installed skill is available on the next turn; use `$impeccable audit`, `$impeccable polish`, or `$impeccable hooks status`.

## Candidate changes

- Sentence-case sans-serif page and panel headings; the existing Geist/Geist Mono family, brand, neutral themes, green/custom accents, and numerical formatting remain.
- Larger metric labels, provenance text, conversation previews, timestamps, and inbox filter labels.
- The earning-license average now has a descriptive heading and a separate period label. The original calculation and caveats remain.
- New/reset default dashboards place the fleet summary beside the average metric on desktop. The average metric spans the tablet row. Saved custom layouts are not migrated; manually added fleet summaries still default to full width.
- Selected licenses and conversations use the existing accent surface instead of inset edge stripes. Keyboard focus styles remain.
- Panels use their existing border without the extra shadow. License headings gain more separation from the table.

The shared widget registry is imported by the Worker. Its exact two-line capability/default change is recorded in `docs/context72-production/impeccable-dashboard-layout-delta.json`, extending the existing source preservation chain without changing prior manifests. No provider, authentication, billing, or messaging backend logic was edited.

## Verification and visual evidence

`npm run verify` passed: lint, TypeScript/build, 2,154 backend tests, 214 CI/script tests, message-provider and account checks, contract/secret/client/bundle audits, and the repository's GET-only public canary. The final tablet CSS refinement also passed lint/build and browser verification. `git diff --check` passed.

48 exact 1000px-high viewport captures cover Overview, Licenses, and Messages, dark/light, at 375, 768, 1280, and 1440px. Every capture checked actual `innerWidth` and document scroll width. No document overflow or browser console errors were observed. The native browser screenshot helper scaled captures incorrectly, so final evidence uses the in-app browser's scoped CDP viewport and screenshot capabilities. Motion was reduced and images were directly inspected with `view_image`.

Both versions share the same synthetic fixture BFF. The baseline source is a frozen `git archive HEAD`. Preview cache state initially caused the after chart to use a fallback series; a fresh preview origin resolved it. Final captures show the same settled allocation series and amounts. Timestamps can differ because each screenshot is a separate capture. No production sign-in, account mutation, send, or deployment was performed.

Inspected comparison points: heading case/type/scale; metric-label readability; default-grid placement and chart height; green accent and neutral-theme consistency; inventory density/row alignment; mobile wrapping and inbox selection. Above-the-fold content changes are limited to the average metric heading/period, typographic casing, and resulting placement. Numerical values and product claims were preserved.

Interactive checks: dashboard edit mode; fleet size Full/Wide; Add Metrics dialog open/close; chart 30D/7D; license search (Cedar returns 200 of 1,000); mobile conversation open/back; mobile navigation dismissal with Escape. No replies were sent. These are browser/viewport checks, not physical-device or full screen-reader certification.

Detector: 17 raw source findings before, 15 after. The two removed findings are the license evaluation border and focused-row stripe. Fourteen remaining findings are the incumbent Geist family declarations; one is an out-of-scope landing-page plan accent. No rules or values were suppressed. A detector count is not a visual-quality score.

## Review

Open `http://127.0.0.1:5196/` while the local review server is running. It supports screen/theme/viewport selection, side-by-side viewing, a comparison slider, and full-resolution image links. The standalone file is `artifacts/impeccable/index.html`; preserve it with its `before/` and `after/` image folders.

- Frozen before app: http://127.0.0.1:5197/#/overview
- Candidate app: http://127.0.0.1:5195/#/overview
- Fixture BFF: http://127.0.0.1:8798
- Evidence: `artifacts/impeccable/viewports.json`, `interactions.json`, `verify.log`, `final-build.log`, `setup-doctor.json`, and the before/after detector JSON.

To reopen the review: `python3 -m http.server 5196 --bind 127.0.0.1 --directory artifacts/impeccable`.
To run the candidate: start `PORT=8798 BFF_MODE=fixture BFF_DEMO_SESSION=1 node server/index.mjs`, then `VITE_BFF_URL=http://127.0.0.1:8798 npm run dev -- --host 127.0.0.1 --port 5195 --strictPort`.

The first pass is deliberately restrained. Review the comparison before deciding on larger navigation, dashboard grouping, font, or branding changes.

## Expanded console pass

The follow-up request extended the rendered comparison to all 15 console routes, including the direct owner-gated Community Manager route, and both Insights subpages (Network incentives and Reward review). The comparison picker now has 17 screens and updates its live before/after links to the selected route.

Further changes:

- Reused the console caption token for undersized source notes, labels, table metadata, and contextual information across Nodes, Insights, Trends, Rewards, License Pass, Security actions, and Settings. Shared data-table headers and task-table headers now use sentence case, normal tracking, and readable captions.
- Increased Insights subnavigation links to 44px and the console label size. Node search/sort, task filters/search, and timeframe controls have 44px minimum mobile targets.
- Tasks now has one page-level heading and a second-level “Task allocations” heading.
- Settings and automation siblings now use distinct, account-scoped React keys. The previous shared identity key produced a console warning on Settings; navigation and recapture after the fix produced no new error logs.
- License Pass read failures now identify a load failure and offer a retry, instead of incorrectly describing a failed save. No API authorization behavior was changed.

`npm run verify` passed again after these changes, including lint, TypeScript/build, 2,154 backend tests, 214 CI/script tests, and the repository audits/canary. The React guidance was checked for the edited components: existing lazy boundaries and hook dependencies remain, no additional effects or render-time data fetching were introduced, keys are distinct, and heading semantics are corrected. `git diff --check` passed.

Expanded evidence: `artifacts/impeccable/expanded-viewports.json` records 272 captures: 17 screens × 2 versions × 2 themes × 4 widths (375, 768, 1280, 1440), each 1000px high. No document overflow was observed. Capture checks include actual viewport width and agreement between chart SVG viewBox width and rendered width, preventing captures taken before ResizeObserver has settled. Reduced motion is temporary and reset afterward. Some CDP captures transiently failed; only successful captures at the expected dimensions were retained. This is viewport evidence, with contact sheets and individual images inspected; it is not certification of every authenticated state.

New interaction checks: node search narrows to one result; node detail shows 200 earning licenses; task status and 7D period controls update the returned view; Bridge search reaches an empty state and clears, and returned request details expand; Insights opens Network incentives and returns to the analysis summary. Receipt: `expanded-interactions.json`. Local review data only; no sends, issuance, checkout, preference save, or production account changes.

### Runtime scope limits

- Account and Billing: demo membership/unavailable notices. Authenticated plans, invoices, usage, and checkout are not verified.
- Community Manager: owner-access notice. Owner review and delivery controls are not verified.
- Reward review: demo-mode gate. Authenticated case review is not verified.
- License Pass: the existing local fixture read returns `AUTH_ORIGIN_REQUIRED` in both versions. The surrounding form and error state are visible, but configuration, token creation, pool updates, and issuance are not verified. The message was corrected; the origin guard was preserved.
- Public landing, legal, authentication, and share/claim routes are outside this console pass.

The initial source-detector count remains recorded as initial evidence; it was not rerun simply to produce a new score. The broadened pass is backed by rendered viewport and interaction evidence, the corrected Settings console warning, and a fresh full verification log (`expanded-verify.log`). Nothing has been merged or deployed.

## License preview and scoped reward navigation

The reported bottom-left preview was a real CSS cascade defect. At widths of at least 1400px, the later `.license-workbench-layout > .license-inspector` rule replaced `position: fixed` with `position: sticky`, placing the preview after the table. Reproduction at 1743px showed a sticky panel at x=288, y=658. The obsolete inline-column positioning rules were removed. The preview is now a fixed, inset right panel at all breakpoints; at 375px it uses 12px side margins. Its height is bounded by the viewport and its contents scroll internally on short screens. It remains non-modal, so the operator can focus another row directly.

“View rewards” previously navigated to the account Rewards route with a focus token, which did not make its account records license-specific. It now opens the selected license workspace directly on its existing History / Rewards & uptime tab. The workspace’s own Rewards quick action opens that tab too. Ordinary Open full workspace still opens Overview. The existing opaque account-scoped route reference and license-history read endpoint remain in use.

The preview has a named complementary landmark, moves keyboard focus into itself, and returns focus to the opener on Escape or Close. Opening the workspace clears the preview so returning to the inventory does not leave a stale popup. No provider mutation, account security, history calculation, or reward-normalization logic was changed.

Runtime evidence: Cedar License 658 requested `GET /api/licenses/history?licenseId=demo-license-658&days=30`; switching to Harbor License 318 requested `demo-license-318`. Reload preserved license and history tab. Browser Back returned to inventory. Escape and Close returned focus to the original row. Ten captures checked five widths (375, 768, 1280, 1440, 1743) in both themes, and a 768×540 check confirmed internal scrolling and a reachable reward action. No new browser console errors were recorded. Source history/navigation tests passed; the full repository verification was rerun. The initial full run caught a changed accessibility label expected by an existing test; the established label was retained with the license title as its description, then verification was rerun.

Review: `http://127.0.0.1:5196/license-preview/`. Evidence lives in `artifacts/impeccable/license-preview/checks.json`, the local screenshots, `license-preview-tests.log`, and `license-preview-verify.log`. The “before” image is the supplied user screenshot, so it is not a matched viewport/time capture. Synthetic history amounts are illustrative and this pass does not establish production amount parity. The original 272-image console benchmark remains the preceding pass; these additional preview captures document this specific follow-up.

## Main integration

Before publication, this branch was rebased onto main commit `6f5a4526c5150a502ef195b4391455dfb9fd532e`, which adds the independently reviewed authentication/storage isolation fix. Both source-preservation deltas remain in sequence; the UI registry delta still changes only widget sizing. Official skill Markdown whitespace was normalized without changing its instructions. Local screenshot artifacts remain excluded from Git.
