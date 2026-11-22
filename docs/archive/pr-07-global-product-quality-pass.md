# PR #7 Agent Plan: Global Product Quality Pass

## Objective

Perform the final end-to-end product pass that makes NodeHub feel like one coherent application built by one experienced product team.

PR #1 through PR #6 deliberately improve individual workspaces. PR #7 is not another page redesign. It is the cross-product pass that finds what remains confusing, inconsistent, slow, inaccessible, redundant, or unfinished after those changes land.

The agent is expected to use the product extensively and keep iterating until meaningful improvements become hard to find.

Guiding rule:

> Remove friction, remove duplication, make state obvious, and make every interaction feel intentional.

Do not add features simply to make the PR look substantial.

---

## Prerequisite

Start final implementation after PR #1 through PR #6 are merged or their intended changes are present on the branch.

This PR is allowed to touch shared shell/navigation/UI code broadly, but it should not reopen solved information architecture unless end-to-end testing reveals a real conflict.

Before editing, read:

- `docs/pr-01-overview-command-center.md`
- `docs/pr-02-insights-analysis-workspace.md`
- `docs/pr-03-rewards-trends-rationalization.md`
- `docs/pr-04-nodes-fleet-operations.md`
- `docs/pr-05-licenses-distribution-workflows.md`
- `docs/pr-06-messages-support-workflow.md`

---

# Definition of done

A successful PR #7 should make these statements true:

- A new operator can understand where to go without learning NodeHub’s internal data architecture.
- Similar controls look and behave the same everywhere.
- Similar data states are described the same way everywhere.
- Page navigation does not cause unnecessary reloads or loss of context.
- Empty/loading/error states feel designed, not incidental.
- Mobile and tablet layouts feel native, not collapsed desktop layouts.
- Keyboard use is efficient.
- The product remains truthful about partial/provider data.
- No page has obvious “because we could” cards, controls, or duplicate links.
- Major workflows have a natural first action and a clear next step.
- Perceived performance is materially better even where provider latency cannot be eliminated.

---

# Phase 1: Full product audit before editing

Use fixture/demo mode and, where safe/available, a real read-only account.

Walk every authenticated page and major state:

- Overview
- Nodes
- Rewards
- Trends
- Insights
- Tasks
- Dispenser
- Messages
- Network Incentives
- Bridge
- Licenses
- Security
- Settings

For each page record:

- first thing the eye sees
- primary action
- duplicate information
- confusing labels
- dead/disabled controls
- unnecessary cards
- unnecessary clicks
- inconsistent spacing/control patterns
- loading behavior
- empty state
- partial/error state
- mobile behavior
- keyboard order
- URL/context behavior
- request count and obvious latency

Do not begin by changing CSS. Build the issue inventory first.

Classify findings:

- P0 broken / misleading
- P1 high-friction / high-frequency
- P2 consistency / polish
- P3 nice-to-have

Fix P0/P1 first. Remove low-value P3 additions rather than accumulating them.

---

# 1. Rationalize global navigation

The current navigation has many top-level destinations. After the earlier PRs, review whether the final set and ordering still match user jobs.

## Recommended navigation model to evaluate

### Operate

- Overview
- Nodes
- Licenses

### Analyze

- Insights
- Trends
- Rewards
- Network Incentives only if it remains meaningfully distinct

### Support / distribute

- Messages
- Dispenser
- Tasks if Tasks is an operator workflow rather than analysis

### System

- Bridge
- Security
- Settings

This grouping is a starting point, not a mandatory final taxonomy.

Requirements:

- Most-used destinations should be easiest to reach.
- Do not keep two top-level pages that now answer the same question.
- If Network Incentives materially overlaps Rewards/Insights after PR #3, decide whether to merge, rename, or demote it based on actual remaining content.
- Do not hide important operational pages in vague menus.
- Collapsed sidebar retains accessible labels and useful hover titles.
- Mobile navigation remains fast and understandable.

If a page is removed/merged, preserve safe redirects/deep-link behavior where practical.

---

# 2. Standardize page anatomy

Every primary workspace should use a recognizable structure.

Preferred grammar:

1. Page title + one-sentence purpose
2. Primary page action(s), max 1-2
3. Active context/freshness only when relevant
4. Main content in decision order
5. Contextual drilldowns
6. Secondary disclosures/details

Audit and remove:

- generic action-card directories
- repeated “view X” links after every section
- duplicated page descriptions inside cards
- large explanatory paragraphs above obvious controls
- empty cards whose only content is unavailable state

---

# 3. Standardize terminology

Create one terminology pass across the product.

Review at minimum:

- Unetwork vs legacy Unity wording
- NodeHub naming
- UNO / ULO terminology
- license vs node wording
- rewards / UP / USD display
- available / pending / recorded / withdrawn
- bound / leased / reporting / active / earning
- snapshot / scan / current page / complete fleet
- “provider” / “upstream” language

Rules:

- User-facing copy should use product/operator language first.
- Internal API terminology belongs in diagnostics/disclosure.
- Same concept should not have different names on different pages.
- Do not change terminology when the difference reflects genuinely different provider semantics.

Add a small source-of-truth constants/copy layer only if it reduces real inconsistency.

---

# 4. Standardize loading, stale, partial, and error states

Audit every resource-driven surface.

## First load

- Use stable skeletons/placeholders where useful.
- Avoid blank pages with one loading sentence.
- Do not fabricate values.

## Refresh

- Keep last successful data on screen when possible.
- Show subtle refresh state.
- Preserve typed input and selections.

## Partial

- Keep unaffected modules usable.
- Place the warning near the affected evidence.
- Never treat missing as zero.

## Error

- Use plain language.
- Offer Retry where it can work.
- Do not expose raw provider error strings unless in diagnostics.
- Avoid `role="alert"` for every non-urgent issue.

## Empty

Differentiate:

- true empty
- not loaded
- unavailable
- no search match
- no records in this time window
- feature not yet verified/enabled

These must not collapse into the same “No data” state.

---

# 5. Standardize freshness and coverage

The product has several data scopes:

- current provider page
- account-wide directory index
- cached complete inventory snapshot
- current statistics snapshot
- full fleet scan
- NodeHub scan observation history
- reward daily history
- per-license history

Create one visual language for freshness and scope.

Examples:

- `Current page`
- `Full fleet · observed 18 min ago`
- `Inventory snapshot · Sep 16 10:42 UTC`
- `Rewards through Sep 16 UTC`

Requirements:

- Scope labels appear only where misunderstanding is plausible.
- Do not repeat caveat paragraphs.
- Use one compact disclosure for detail.
- A stale successful result should be visibly different from a current refresh failure.
- Do not use one global Updated time when sections have different observation times.

---

# 6. Remove unnecessary interaction cost

Audit every common workflow for clicks.

Targets:

- Find a license
- Inspect a low-performing license
- Move from Overview attention item to the affected record
- Review rewards
- Change reward window
- Open license history
- Prepare distribution
- Find a ULO conversation
- Reply to a ULO
- Return to prior filtered list

Look for:

- intermediate cards that add no decision
- duplicated confirmation before read-only actions
- menus with only one useful item
- search that requires page selection first
- loss of filters when opening detail
- focus reset to the top after closing detail
- secondary buttons competing with primary actions

Preserve confirmation for actual writes/high-risk actions.

---

# 7. Audit all disabled controls

Every disabled control should answer: why is this here now?

Remove disabled UI that exists only as a placeholder for future functionality.

Keep disabled controls only when:

- the action is normally available but temporarily blocked by current state, or
- seeing the unavailable action materially helps explain the workflow

For future/unverified provider features, prefer one compact boundary state over multiple dead buttons.

This is especially relevant to:

- Dispenser publishing
- unverified lease actions
- account writes
- unavailable broadcast/send modes in unsupported environments

---

# 8. Responsive product pass

Test at minimum:

- 320/375px
- 430px
- 768px
- 1024px
- 1280px
- 1440px
- very wide desktop

Audit:

- card stacking order
- table overflow
- filter wrapping
- sticky headers/sidebars
- dialog width
- chart readability
- search controls
- action bars
- long IDs
- large numbers
- mobile navigation
- conversation workbench
- license detail

Do not solve mobile by shrinking text below comfortable sizes.

Prefer reflow and progressive disclosure.

---

# 9. Accessibility pass

Treat accessibility as product quality.

Perform keyboard-only walkthroughs of every major workflow.

Verify:

- Skip to content
- page-heading focus on navigation
- sidebar and mobile nav focus behavior
- dialogs trap and restore focus
- buttons/links have visible focus
- filter chips expose state
- tables/grids have useful semantics
- charts use the improved accessible interaction model
- no giant series of chart tab stops
- live regions are not noisy
- status is not color-only
- errors are announced appropriately
- touch targets are adequate
- headings are hierarchical
- forms have persistent labels
- tooltips do not contain required-only information
- 200% zoom
- reduced motion
- custom accent contrast in light/dark themes

Automate what can be automated, but still do manual keyboard inspection.

---

# 10. Perceived performance pass

Provider latency will exist. NodeHub should still feel responsive.

Audit:

- route chunk sizes
- lazy boundaries
- duplicate account reads
- repeated directory/index requests
- search cancellation
- stale-while-refresh behavior
- component rerenders on large fleets
- large table rendering
- charts on long histories
- page navigation with cached data
- unnecessary full scans
- hidden components still fetching

Preferred behaviors:

- route navigation is immediate
- previously loaded safe data can reappear immediately and revalidate
- expensive scans are explicit/on-demand
- search shows progress rather than freezing
- opening detail fetches detail only
- background refresh does not wipe the screen

Use existing benchmark/audit scripts and add targeted measurements where useful.

Do not trade away provider ownership/scope checks for speed.

---

# 11. Visual consistency pass

Keep the existing restrained NodeHub visual language.

Audit:

- radius
- borders
- shadows
- section spacing
- card padding
- page max widths
- form control heights
- button sizes
- icon sizes
- muted text contrast
- uppercase/mono label usage
- status badges
- tables
- drawers/dialogs
- empty-state icon use

Avoid:

- extra gradients
- glassmorphism
- excessive shadows
- decorative icons without meaning
- excessive badges
- nested cards inside cards
- too many bordered boxes

The product should feel quiet and precise.

---

# 12. Copy quality pass

Read every visible sentence as if explaining the product to a paying UNO.

Remove copy that sounds like:

- internal engineering documentation
- API caveat text repeated everywhere
- database terminology
- defensive legal explanation where a concise disclosure is enough

Prefer:

- short labels
- active language
- clear actions
- direct explanation of unavailable states

Do not remove important truthfulness or risk boundaries.

---

# 13. Cross-page context and deep links

Audit operator context across all pages.

Requirements:

- focused license survives reasonable cross-page navigation
- reward window survives only where semantics align
- filters do not unexpectedly leak into unrelated pages
- context chips appear only when relevant
- clearing context is easy
- deep links open the intended page/state
- back navigation returns to the prior useful context

Remove context persistence that causes surprise.

---

# 14. Security and write-boundary regression

UX changes must not weaken safe mutation boundaries.

Verify:

- wallet/account identity remains server-bound
- preview/confirm/readback remains intact for writes
- disabled/unverified provider mutations stay disabled
- no sensitive provider tokens reach the browser
- account-scoped cache cannot bleed across identities
- logout clears account-specific UI/cache appropriately
- changing wallet/session cannot leave prior tenant data visible

Do not bypass a security check because it adds latency.

---

# 15. Browser and failure-state acceptance matrix

At minimum test:

## Account state

- signed out
- connecting
- cancelled wallet request
- authenticated live/read-only
- demo fixture
- session expired
- wallet/account mismatch

## Data state

- healthy populated account
- empty account
- partial summary
- current page only
- complete scan available
- stale scan
- scan refresh failure
- inventory build
- stale inventory refresh
- reward history missing
- messaging unavailable

## Device/layout

- mobile portrait
- tablet
- laptop
- desktop
- ultrawide
- light
- dark
- custom accent
- 200% zoom
- reduced motion

## Input

- mouse
- keyboard only
- touch-sized viewport

---

# 16. Testing and instrumentation

Run and keep green:

- lint
- typecheck/build
- server tests
- CI tests
- contract audit
- secret scan
- client artifact audit
- bundle audit
- public canary
- Cloudflare acceptance/smoke where applicable

Use `npm run verify` as the baseline, but do not treat a green suite as sufficient product acceptance.

Add regression tests for shared behavior changed in this PR, especially:

- navigation/deep-link behavior
- stale resource presentation
- focus restoration
- context persistence
- merged/redirected routes
- scope/freshness copy helpers
- account cache separation

---

# Implementation order

## Phase 1: audit only

Create the P0-P3 issue inventory before broad edits.

## Phase 2: navigation and page taxonomy

Resolve duplicated/ambiguous top-level destinations first.

## Phase 3: shared state grammar

Standardize loading/error/empty/stale/freshness/coverage.

## Phase 4: interaction cleanup

Remove unnecessary clicks, dead controls, duplicate action cards, and context loss.

## Phase 5: responsive/accessibility

Run systematic viewport and keyboard passes.

## Phase 6: performance

Measure and fix duplicated reads, rerenders, search delays, and route cost.

## Phase 7: visual/copy polish

Only after behavior is correct, tune spacing, labels, and visual consistency.

## Phase 8: final product walkthrough

Use the app again from scratch.

Repeat the audit.

Do not stop at the first pass. Fix the second-order issues created by the cleanup until remaining findings are low-value.

---

# Likely files

This PR may touch many shared files. Inspect before editing:

- `src/App.tsx`
- `src/components/dashboard-shell.tsx`
- `src/components/operator-context-bar.tsx`
- `src/lib/navigation.ts`
- `src/lib/operator-context.ts`
- `src/lib/resource-state.ts`
- `src/index.css`
- shared UI primitives under `src/components/ui/`
- page components changed by PR #1-#6
- route/resource performance helpers
- test and browser-acceptance scripts

Do not rewrite working page implementations merely for consistency if a shared primitive can solve the issue safely.

---

# Non-goals

PR #7 does not:

- invent new provider capabilities
- enable unverified writes
- add speculative AI features
- replace the NodeHub brand
- add decorative visual complexity
- weaken data-scope caveats
- turn every page into the same generic dashboard

Consistency means shared grammar, not identical layouts.

---

# Acceptance criteria

PR #7 is complete when:

- Navigation reflects operator jobs and no obvious duplicate destination remains.
- Every page has a clear primary purpose/action.
- Common state language and interaction patterns are consistent.
- Dead placeholder UI is removed.
- Common workflows require fewer unnecessary clicks.
- Back/detail/context behavior is predictable.
- Search and page navigation feel responsive.
- Stale valid data remains useful during refresh.
- Partial failures are localized.
- Mobile/tablet/desktop layouts all look intentional.
- Keyboard-only workflows are efficient.
- Custom accent/light/dark contrast remains usable.
- Security/write boundaries are unchanged or stronger.
- `npm run verify` passes.
- Full manual product walkthrough passes after the final iteration.
- The agent can document no remaining P0/P1 usability issues and only low-value P2/P3 observations.

---

# Final deliverable

In addition to code, the PR description should include:

- Major product changes
- Pages/routes merged, renamed, or reordered
- Performance before/after measurements where obtained
- Accessibility checks completed
- Responsive viewport matrix completed
- Remaining known limitations that are genuinely provider/platform constraints
- Screenshots of major final workspaces in light and dark mode
- Confirmation that provider mutation/security boundaries were not weakened

This PR is the final quality gate before calling the current NodeHub experience product-complete enough for broader external use.