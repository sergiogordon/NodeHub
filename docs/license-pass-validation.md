# License Pass validation, October 3, 2026

PR39 is the single multi-pass merge path. Its original head was
`b1aeaff00dcece235f719398224e20951cc52914`; the cloud reconciliation incorporates
main `a106a4945c65defd327a54935f608ef02d611598` in
`350636936cff54d0180f83800c5ae635e60236cd`. Settings PR47, live Luna Settings,
remembered sessions and reply fixes are retained. Settings, Luna, reply
components and session logic are unchanged from this main. PR39 retains its
native owner-only file-permission helpers for encrypted local stores.
Work is isolated at
`/workspace/unetwork-uno-dashboard-multipass`; the original checkout is retained.
Official-review corrections are implemented in `709bb26b4882a006c8afdff5871c4469c87d0d46`.

## Verification

On Node 24.19.0/Linux, `NODE_USE_ENV_PROXY=1 npm run verify` passes:
lint, typecheck/build, **1,327 BFF tests and 128 CI tests**, no failures,
skips or cancellations, provider-drafting checks, the Settings request-boundary
check, contract audit, secret scan, client audit, upstream bundle audit and
anonymous public canary. The bundle audit covers 85 assets with no missing
registered calls. Both public canary routes return 200 with valid schemas.
The production dependency audit reports zero vulnerabilities. Earlier bundle
fetch failures were environmental and the unchanged audit passed on retry.

The focused License Pass and migration replay command passes **130 tests**:
`node --test server/license-pass*.test.mjs server/storage/d1-license-pass-store.test.mjs server/storage/support-pilot-migrations.test.mjs`.
This includes real local SQLite, independent D1 adapters, ownership/token
isolation, split evidence, lifetime-cap and pool races, duplicate admission,
session failure, interrupted activation, uncertainty and reconciliation.
Migration replay applies actual 0016 before and after support migration 0017,
preserving support-run records and the prior License Pass projection.
The official-review regressions verify complete issuance through the legacy
public claim route, cross-route idempotency and truthful widget availability
after cap exhaustion, zero cap, expiry, missing origins or disabled pilot/gates.

Development, staging and production Worker **dry-runs** pass. They package code
and list bindings; they do not deploy or apply migrations. The saved environment
needs a writable temporary Wrangler config directory for these local runs.

## Browser evidence

Headless system Chromium and the existing test scripts run only synthetic
provider transport. The pass fixture rejects every external provider call.
The pass check passes at **375, 768, 1280 and 1440px**, with no page errors or
horizontal overflow. It checks independent splits/pools/terms/origins/caps,
literal ULO-to-provider-UNO conversions (45 to 55, 25 to 75), repeated canceled
edits, rotation preserving pause, explicit pause/resume, stale revision refusal,
a lost committed save response and a lost committed create response. Uncertain
commands block further mutations until Refresh pass reads the saved state;
repeated clicks after an interrupted create leave exactly one new paused pass.
Screenshots exclude integration tokens.
The official handoff regression uses a controlled delayed initial pass read and
a small synthetic complete catalog. It follows the actual Licenses bulk action,
keeps selection through refresh, new destination creation and canceled form
edits, adds the license through the real local BFF and verifies the shared
selection clears on success. `handoff-selected.png` records the selected rows
and enabled pool action without an integration token.

Current-main regression scripts also pass:

- Settings: 11 flows and eight dark/light responsive layouts.
- Luna Settings: 32 checks, including interrupted save, consent, stale revision,
  key removal, failed requests, session expiry and no browser key persistence.
- Luna support: 52 checks, including lost/repeated runs, late replies, revoked
  or expired reviews and manual recovery.
- Message drafting: 124 browser checks, no failures or browser errors.
- Remembered device/session: 32 checks, encrypted persistence, token privacy,
  reload and expiry/revocation recovery.

Evidence: `docs/evidence/license-pass/browser-check.json`, the four portal PNGs,
`current-main-settings/report.json`, and the preserved browser reports. Browser
dependencies remain outside the application; the dependency lockfile is unchanged.
Historical October 2 results remain in `verification-20261002.json`; they are
not the current cloud counts. Native Windows ACL execution is historical evidence;
this Linux run retains its checks and verifies POSIX permissions.

## Review and release status

Implementation head `3506369` passed GitHub Verify run **37094435696**.
Official Code Review was requested on PR39 and is tracked there. Review and CI
must cover the **final remote head** before any merge; a pending or previous-head
review is not clearance. The feature branch is published for review. No merge,
Worker deployment, remote migration, real issuance or customer send has occurred.
The first official review identified the reservation-only legacy public route
and the widget's incomplete availability calculation. Both are corrected in
`709bb26`, with four new memory/D1 regressions. Full verification, the pass
browser suite and production Worker dry-run passed again after these changes.
Final review and CI outcomes are recorded on PR39 to avoid changing the reviewed
head solely to embed its own commit identifier or later Actions result.
The next official review found an asynchronous editor reset discarding the
Licenses handoff. Pool selection is now separate from form resets; account
boundaries and explicit selection/pool actions retain their clearing behavior.
Full verify, final lint and the expanded browser suite pass after this fix.
The proposed schema release plan and its read-only preflight/postflight SQL
also pass local SQLite validation with a seeded legacy import and deliberate
drift detection. No command was executed against a remote database.

See `license-pass-multipass-rollout.md` for the schema-first release prerequisite
and `overnight-nodehub-assessment.md` for the staged acceptance failure and
bounded trial/CCV backlog. Issuance, paid billing and reward review remain off;
the user's nightly digest investigation hold is preserved.
`license-pass-schema-release-plan.md` gives the exact parent-review sequence,
write-compatibility freeze, preservation evidence and recovery limits.
