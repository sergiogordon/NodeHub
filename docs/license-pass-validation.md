# Local License Pass validation

The implementation was isolated on `feat/license-pass-safety-multipass`, starting
from verified main `c0df463939f44f65a522bc63c24cdfd9d15cbd62`. Remote main later
advanced to PR38 `57e6bff1882301376b604d43d30a252b1914dc07`. Its landing-page and
synthetic screenshot changes have no overlap with the feature. The feature patch
applies cleanly to a separate detached checkout of that current base; its assets
are preserved. PR38 main plus the feature passes lint/build, audits and production
Worker dry-run. Its BFF/CI counts and failure locations match the starting-main
comparison below. No unpublished branch was fetched, merged or altered.

## Passed checks

- 89 focused License Pass tests: synthetic providers only, including real local
  SQLite transactions and two independent D1 adapters sharing one database.
- Type/build and full lint, including the portal and local browser harness.
- Secret scan, contract audit, client credential audit and bundle audit.
- Worker dry-run: development, staging and production profiles; no deployment.
- Public canary: anonymous `kyc.countries` and `bridge.config` reads, both 200 with
  valid schemas. No authenticated provider request or mutation was performed.
- Browser: headless Chromium, loopback-only network, 375/768/1280/1440 px,
  no document/field overflow or page errors. Two separate synthetic pools with
  75% UNO / 25% ULO and 30% UNO / 70% ULO; independent durations, uptime,
  visibility, origins, budgets and UTC expiry; repeated cancel, token rotation
  preserving pause, explicit pause/resume and token-free screenshots.
- Local migration: retained legacy IDs/hashes/settings, encrypted code bytes,
  historical issued split, pool ownership, paused imports, frozen rollback
  projection and SQLite integrity.

Safety coverage includes tenant/session/token confusion, malformed percentages
(including fractional/string/null), strict settings authorization and Origin,
newly flagged/in-transit/bound/leased licenses, ownership changes, domain
rejection, pass expiry, pilot restrictions, duplicate pool races, concurrent cap
exhaustion, duplicate request keys, stale edits, mid-verification policy changes,
uncertain readback, failed activation quarantine and expired in-flight holds.
Production refuses ephemeral admission/issuance storage. Existing source
approval and deployment gates remain disabled.

## Reproduced baseline failures

On untouched starting main, the BFF run reports 1,119 tests, 1,108 passing and
11 failing. This feature reports 1,141 tests, 1,130 passing and the same 11
failures. The reporter also lists a parent-suite cleanup error for the D1 pass
store. The exact failure-location lists match; no assertions were weakened and
no unrelated Windows fixes were imported.

The unchanged failures are Windows file-URL handling (`/C:/...`) in esbuild-based
render/session tests, POSIX-only encrypted filesystem path validation in audit,
auth, earning snapshot, production HTTP, tenant directory and wallet session
tests, and an open SQLite handle causing EPERM during pass-store cleanup. Node
23 also produces broader TypeScript/runtime failures, so the comparisons use
Node 24.21.0. Sandbox execution initially failed on `lstat C:\Users\gordo`;
checks were run with reviewed local execution access instead.

The independently run CI-script suite reports 119 tests, 93 passing and 26
failing on both unchanged main and the feature. Failure locations match:
Windows file URL handling, subprocess Git/shell assumptions and POSIX file-mode
assertions in deploy/nightly/OCR harness tests. These tests use local mocks;
no OCR/model call was made. `npm run verify` stops at the unchanged BFF failures,
so all later audits and the public canary were explicitly run separately.

The unchanged dependency lockfile has four npm audit findings: two high
(`brace-expansion`, `undici`) and two moderate (`miniflare`, `wrangler`). No
package or lockfile was changed. These remain separate dependency review work.

## Evidence and remaining review

`docs/evidence/license-pass/browser-check.json` records the browser results;
`verification.json` records exact baseline failure locations and exit statuses.
The four portal PNGs are synthetic and contain no integration tokens. The native
Windows agent-browser check produced ineffective clicks/black screenshots, so
final evidence was captured with an independent headless Chromium harness.
Browser tools were installed outside the repository; no browser dependency was
added to the application.

The current Library helper was attempted once as an ordered four-file upload.
It reported `Library prepare_uploads is not available` in this Windows runtime.
No Library save is claimed; screenshots remain local and no private URL is
provided.

Migration 0016 is local-only and needs separate approval. Deployment/activation,
one-owner pilot selection, exact customer pools/terms and unattended owner-session
refresh remain separate review steps. No persistent grant was added. Nothing was
pushed, deployed, leased, redeemed or sent to a customer.

## Exact changed files

- `docs/evidence/license-pass/browser-check.json`
- `docs/evidence/license-pass/portal-1280.png`
- `docs/evidence/license-pass/portal-1440.png`
- `docs/evidence/license-pass/portal-375.png`
- `docs/evidence/license-pass/portal-768.png`
- `docs/evidence/license-pass/verification.json`
- `docs/license-pass-multipass-rollout.md`
- `docs/license-pass-validation.md`
- `migrations/0016_license_pass_definitions.sql`
- `scripts/license-pass-browser-check.mjs`
- `scripts/license-pass-local-preview.mjs`
- `server/bff.mjs`
- `server/dashboard-render.test.mjs`
- `server/license-pass-bff.test.mjs`
- `server/license-pass-policy.mjs`
- `server/license-pass-provider.mjs`
- `server/license-pass-public.test.mjs`
- `server/license-pass-safety.test.mjs`
- `server/license-pass-widget.mjs`
- `server/license-pass-widget.test.mjs`
- `server/license-pass.mjs`
- `server/license-pass.test.mjs`
- `server/live-data.mjs`
- `server/storage/d1-license-pass-store.mjs`
- `server/storage/d1-sqlite-integration.test.mjs`
- `src/components/dispenser-workspace.tsx`
- `src/lib/license-pass-api.ts`
