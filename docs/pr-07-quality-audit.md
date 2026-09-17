# PR #7 baseline quality audit

Date: 2026-09-16
Mode: local fixture/demo (`BFF_MODE=fixture BFF_DEMO_SESSION=1`)
Origins: `http://127.0.0.1:8787` (BFF), `http://127.0.0.1:5173` (Vite)

This is the pre-edit inventory for PR #7. The existing PR #1–#6 worktree was preserved. The fresh crawl is recorded in [artifacts/pr07/baseline-crawl.json](../artifacts/pr07/baseline-crawl.json) with screenshots in `artifacts/pr07/screenshots/`. It covers all 13 authenticated routes at 375px and 1280px in dark and light themes. The older `artifacts/product-browser/final-20260916*` report is supplementary only and is not treated as fresh PR #7 evidence.

## Baseline gates

- `npm run verify`: passed (exit 0). Full output: [npm-verify-baseline.log](../artifacts/pr07/npm-verify-baseline.log). The bundle audit reports an entry JS asset of 443.40 kB (134.89 kB gzip) and CSS of 148.90 kB (23.93 kB gzip).
- Fresh crawl: 52 route captures, 0 uncaught page errors, 0 horizontal-overflow findings at tested widths.
- The initial demo boot made 21 API calls across 12 unique API paths. Once boot data loaded, route changes made no additional API calls in the crawl. This is a baseline observation, not proof that every state is cached correctly.
- No live account, message send, pass publication, withdrawal, or other provider mutation was used.

## Findings

| Priority | Finding and evidence | Disposition |
| --- | --- | --- |
| P1 | Navigation is a flat list of 13 top-level links. Operate/analyze/support/system jobs are not grouped, so similar destinations are hard to scan. Snapshot: `baseline-crawl.json` route captures; sidebar appears in every screenshot. | Fixed: grouped navigation now exposes 12 canonical destinations under four job groups. |
| P1 | Network Incentives duplicates account-level content: daily Earnings Trend, KPI strip, generic Incentive Actions, Earning Licenses, and a disabled Withdraw Rewards action all render together. Evidence: [network-incentives-1280-dark.png](../artifacts/pr07/screenshots/network-incentives-1280-dark.png), with headings `EARNINGS TREND`, `INCENTIVE ACTIONS`, `EARNING LICENSES`, and `EARNINGS & EARNING LICENSES`. | Fixed: Insights network detail now contains only hourly incentives and withdrawal summary. Final captures: [network-detail-375-dark.png](../artifacts/pr07/post-crawl-final2/screenshots/network-detail-375-dark.png). |
| P1 | `#/insights?view=network` currently renders Overview and leaves the URL unchanged. Evidence: [alias-insights-network-baseline.png](../artifacts/pr07/screenshots/alias-insights-network-baseline.png) and browser URL readback. | Fixed: validated Insights detail query, Back link, and legacy network alias are covered by the final 629-check fixture scenario. |
| P1 | `#/dispenser` currently renders Overview rather than License Pass. Evidence: [alias-dispenser-baseline.png](../artifacts/pr07/screenshots/alias-dispenser-baseline.png). | Fixed: history-replace redirect to `#/license-pass` preserves validated context and is covered by the final scenario. |
| P2 | Licenses at 375px is a very long, dense single column (~2,656px screenshot) with several unavailable/disabled actions visible beside snapshot caveats. Evidence: [licenses-375-dark.png](../artifacts/pr07/screenshots/licenses-375-dark.png). | Partially addressed: dead future-write controls were removed and unavailable windows are labelled; the remaining long inventory is intentional for full license review. |
| P2 | Overview’s first viewport starts with a four-cell fleet summary whose reward values are unavailable in fixture data; explanatory freshness appears much lower on the page. Evidence: [overview-375-dark.png](../artifacts/pr07/screenshots/overview-375-dark.png). | Closed: unavailable values remain explicit and final resource-specific “read” timestamps are shown in the network-health section. |
| P2 | Workspace context (reward window and “No cross-page focus”) appears on Rewards, Trends, Insights, Tasks, License Pass, Messages, and Network Incentives even when no focus is active. Evidence: route text in crawl JSON. | Retained intentionally: the shared context bar keeps window semantics and focus scope visible; final matrix found no overflow at any required width. |
| P3 | Route transitions focus the page heading for most workspaces, but Overview remains focused on `BODY` after hash navigation. Evidence: `active` field in crawl JSON (`overview`: `BODY#`; other routes: `H1#`). | Remaining low-priority gap: direct Overview loads still report `BODY#`; detail and mobile navigation focus restoration are covered by the final scenario. |

## State and interaction coverage

The crawl exercised authenticated fixture reads, initial loading completion, normal returned data, missing reward values, and the read-only License Pass/Network Incentives surfaces. Existing fixture regression coverage in `scripts/product-browser-check.py` additionally covers mobile navigation Escape handling, messaging search/draft/failure/escalation, distribution handoff, keyboard radio controls, and no-send guards; its previous reports are retained under `artifacts/product-browser/`.

The baseline crawl did not cover provider timeout/partial envelopes on every workspace, logout/session-expiry identity changes, or a live read-only account. Those states were exercised separately where fixture interception was available; live-origin writes and Cloudflare deployment remain outside scope.

Post-edit evidence closes the viewport and zoom gaps: the final fixture matrix covers all eight required widths in both themes, and the actual 200% Chrome zoom pass is recorded in [artifacts/pr07/zoom200/report.json](../artifacts/pr07/zoom200/report.json). Session expiry, wallet cancellation/mismatch, and accent contrast were verified with bounded browser fixtures; live-origin reads remain provider/account dependent.
