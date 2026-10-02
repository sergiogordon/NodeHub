# Local License Pass validation

The isolated branch is `feat/license-pass-safety-multipass`, based on verified
main `c0df463939f44f65a522bc63c24cdfd9d15cbd62`. Feature commit:
`e3196a156d6ae4c0d43233a7f4b3d16692337f49`. The narrowly attributed Windows
port is `d222d8d5b2fc235dd9b88d11692e11403cc6e91f`. Current remote main is PR38
`57e6bff1882301376b604d43d30a252b1914dc07`. The final feature and compatibility
patches also pass the complete checks in a separate detached PR38 checkout.
All 16 retained PR38 landing WebP assets are served byte-for-byte unchanged;
its landing components, styles, metadata, browser script and index are unchanged.
No unpublished reply or trial/pricing feature was imported. No other checkout
or branch was altered.

## Final checks

- `npm run verify`: **passed**, including full lint/build, **1,164 BFF tests
  and 127 CI tests**, all passing, no skips or cancellations. This also passes
  on the PR38 composition. Type checking passes independently.
- Secret scan, contract audit, client credential audit and bundle audit pass.
- Worker dry-runs pass for development, staging and production. The final PR38
  production Worker dry-run passes as well. None deploys.
- Public canary performs only anonymous `kyc.countries` and `bridge.config`
  reads; both return 200 with valid schemas.
- 157 focused License Pass/provider/client/render tests pass, including 15
  regressions added for independent review findings. Coverage uses fake providers and real
  local SQLite transactions with independent D1 adapters sharing a database.
- Headless Chromium on both final compositions passes at 375/768/1280/1440 px:
  no page errors or field/document overflow; two exclusive synthetic pools,
  75% UNO / 25% ULO and 30% UNO / 70% ULO; distinct lease/policy settings;
  verified ULO input conversion to literal provider UNO 55 and 75,
  repeated canceled edits, token rotation preserving pause and explicit
  pause/resume. Browser network is restricted to the loopback fixture, whose
  server rejects every upstream provider transport. Screenshots contain no tokens.
- Local migration/rollback tests preserve legacy IDs/hashes/settings, encrypted
  code bytes, issued split history, pool ownership and SQLite integrity;
  imported passes are paused with zero budget and no allowed origins.

Safety coverage includes ownership/session/pass-token isolation, malformed share
percentages, strict setting authorization, fresh flags/transit/lease/device facts,
domain rejection, pass expiry/pause/rotation, pilot restrictions, duplicate pool
races, atomic cap exhaustion, duplicate request keys, stale edits, policy changes
during verification, uncertainty quarantine and expired in-flight holds.

## Independent safety review corrections

The independent review of e3196a identified five concrete blockers, now corrected:

- Provider/storage `sharePercentage` remains UNO. The ULO input converts to
  complementary UNO on edit/save; every labeled response/list/activity view
  shows the correct pair. Marketplace still validates the existing numerical
  provider threshold, now correctly described as UNO at least 50%. Independent
  55/45 and 75/25 fixtures cite the existing official-portal evidence and inventory
  projection; provider readback is fixed data, not an echo of request values.
- Session-failure cleanup atomically releases only an unstarted reservation.
  Reservation, pool, allocation and job settle together; a late duplicate cannot
  release or mark failed an activation already started/issued by another request.
  Tests hold the create call open, fail the duplicate's session, deny a third key,
  test both CAS orders and inject a transactional failure to prove rollback.
- The originally authenticated presented-token hash survives session lookup.
  Activation checks it before its CAS and again at every provider command.
  Rotation while session lookup is blocked produces zero commands; a fresh-token
  replay can complete the same admitted reservation once.
- Legacy public HTTP admission applies the same disabled-issuance gate and rate
  limiter as the request route. Three disabled attempts consume zero budget.
  The deliberate module-only reservation seam remains separately available for
  compatibility; it is not the public issuing/admission boundary.
- V2 and migrated-pass public counts are scoped to the selected pass, matching
  owner counts. Empty pass A cannot advertise sibling B's licenses; reservations
  in B leave A's counts unchanged.

All 15 new regressions pass on in-memory and independent D1 adapters over real
SQLite where applicable. The parent-requested independent re-review of the final
commit remains pending; these test results do not claim that review has occurred.

## Authorized Windows reconciliation

The unchanged starting main and PR38 each reproduced 11 BFF failures and 26 CI
failures (plus a reported D1 cleanup parent-suite error). Initial feature failure
locations matched those baselines exactly. These historical results remain in
`verification.json`; **they are resolved on the final branch**.

The user then explicitly authorized the narrow compatibility fixes from task-2
commit `4e9f61e202fb98e59e646012dd851863a7c78a21`. Only that commit's 28 code/test paths
were ported; neither its two feature-oriented documents nor its parent suggested
reply commit `338bf0135ca54f69361deb8182c5d9099910bc29` was imported.
The task-2 checkout and branch were read only.

The port uses native file URL conversion, native absolute local storage paths,
case-insensitive Windows path collision checks, real owner-only protected Windows
ACLs, exclusive private staging files restricted before writing, closed SQLite
handles, CRLF-normalized workflow reads and Node-based mock CLI subprocesses.
POSIX file privacy assertions remain 0600/0700. Windows assertions verify the
actual ACL and reject an injected permissive rule. Encryption, authenticated
record identity, key validation and authorization remain intact. No assertion
was weakened or skipped. Test worker concurrency is bounded at four; race tests
remain enabled. OCR tests only run local mocks: no real configuration or model
call was made.

Checks use Node 24.21.0. Node 23 had unrelated runtime/TypeScript failures.
Windows restricted execution initially failed on `lstat C:\Users\gordo`;
reviewed local execution access was used for the verification commands.

The dependency lockfile is unchanged. Production dependencies have zero audit
findings. Four existing development-tool findings remain: high `brace-expansion`
and `undici`, moderate `miniflare` and `wrangler`. They require separate
dependency review; no package versions were changed.

## Evidence and remaining review

`docs/evidence/license-pass/verification.json` records baseline and final
counts, the exact compatibility file manifest and check statuses.
`browser-check.json` and the four portal PNGs record the synthetic portal
flow. `pr38-assets-check.json` records preservation and local asset reads.
`docs/license-pass-changed-files.txt` is the complete branch file manifest.
Browser tools are installed outside the application; no browser dependency was
added to the project.

The current Library helper was attempted once as an ordered four-file upload.
It returned `Library prepare_uploads is not available` in this Windows runtime.
No Library save is claimed; screenshots remain local and no private URL is shared.

See `docs/license-pass-security-review.md` for the compact security review and
the exact local-only 0016 SQL. Its checked-out file SHA-256 is `51873b7d8c98d2631f063d82ec73e7fa18f6a4a3499e0c9c1fd3dc59bb3fdb08`;
the canonical Git blob SHA-256 is `fbbed7ac8e824d022ce013e2a22b37dc9b117e1d36e9c50e4a8795a08fbc4e5e` (line endings differ).
0016 needs separate remote approval; it was not applied remotely. Public issuance
remains disabled. Deployment, pilot selection, exact customer pools/terms and
unattended owner-session refresh remain separate review steps. No persistent
grant was added. Nothing was pushed, deployed, leased, redeemed or sent to a customer.
