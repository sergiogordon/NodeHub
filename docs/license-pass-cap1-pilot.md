# Retained cap-one pilot candidate

This is a local, reviewed candidate based on deployed production commit `4a8f4ef0c6cc56103b090c81c876d8f83dfba7b3`. It has not been published, deployed, configured or accepted by a real issuance. General `LICENSE_PASS_WRITE_APPROVED` remains false. The separate source approval applies only to the bounded profile below.

## Runtime bounds

`NODEHUB_LICENSE_PASS_CAP1_PILOT=1` requires an exact tenant, license and ISO UTC expiry in `NODEHUB_LICENSE_PASS_PILOT_TENANT`, `NODEHUB_LICENSE_PASS_PILOT_LICENSE`, and `NODEHUB_LICENSE_PASS_PILOT_EXPIRES_AT`. Issuance additionally requires the exact `lpw_` widget ID in `NODEHUB_LICENSE_PASS_PILOT_WIDGET`, `NODEHUB_LICENSE_PASS_ISSUING=1` and `UNETWORK_LIVE_MUTATIONS=1`. Missing, malformed or expired pins deny new issuance. Choose and approve the exact expiry at the action boundary; the implementation imposes no independent maximum duration.

Every owner operation and provider mutation is restricted to that tenant and license, policy v2, hard limit one, one origin `https://unetwork.crowncapitalventures.us`, provider UNO share 45%, duration 12 months, minimum uptime 50%, marketplace off, and pass expiry equal to the runtime expiry. The widget pin must be present before issuance. The deployed private Messages deadline repair is retained unchanged. General provider command approval and unrelated feature graphs remain unchanged. No migration or UI change is included.

## Ordered pilot boundary

1. Obtain action-time approval for the new persistent widget credential, exact protected website destination/audience and exact UTC expiry. Widget ID is public metadata; the token is a bearer credential, shown once and stored as a hash. Its holder can request the single license subject to the pinned policy and Origin. Origin is not recipient authentication. No token belongs in source, logs, command arguments, screenshots, artifacts or chat.
2. Recheck exclusive provider availability, absent legacy assignment, outside existing Udash dispenser, exact terms, owner session and all empty pass ledgers. Stop if another issuer or uncertain reservation appears. Read-only negative membership is not an atomic cross-issuer lock: the owner must maintain exclusive inventory throughout the window.
3. Seal and publish the reviewed exact source through the authorized release path, deploy initially frozen/issuance off, and verify source identity and unchanged bindings/feature graph. Do not sweep in beta Messages or unrelated migrations.
4. Prepare only the exact cap-one pass/pool while issuing remains off. Record the resulting widget ID without its token. The user must enter and submit the new token directly into the exact branch-scoped Vercel Sensitive/Secret setting; preserve canonical production off/Udash. Verify the intended protected audience and backend/mail identity. Verify an exact empty branch-scoped Slack token override before building; if Vercel rejects, drops or cannot prove it, hold.
5. Build an accepted exact-source protected Preview. Verify its effective settings, trusted configured Origin and unchanged canonical production. Open the time-bounded NodeHub issuance gate only after all pins and independent gate checks agree.
6. Submit only the already-approved own-email request once. Verify one provider allocation, durable request key, identical displayed/emailed code, ULO share 55%, duration/uptime, and one immediate intro. On uncertainty, stop and reconcile the original key; do not mint via another key or issuer, renew automatically or repeat email dispatch.
7. Close the pass, set issuance off and preserve ledgers. Review read-only confirmed same-key recovery and delayed cadence evidence before broader acceptance. Additional live requests or delivery recipients require their own scope.

## Stop and recovery

Close/expiry refuses new admission. With the scoped profile and widget retained, a confirmed assigned same-key recovery is a pure durable read even while frozen, closed or expired: current token, exact Origin, tenant/widget/license, issued allocation and persisted asymmetric terms must all match. It performs no provider/session call, counter update, reservation repair or store write. Ambiguous same-key outcomes remain unconfirmed and require owner read-only reconciliation. Token rotation invalidates the old token; profile flag off removes the recovery exception.

A rollback must first stop new issuance and drain/reconcile in-flight requests. Preserve additive schema, assignments, admissions, ambiguous reservations and mail outbox. Restore the retained frozen Worker if necessary; never rewind durable assignment state or reopen a spent license. Restoring a frozen Worker may remove the candidate's pure recovery endpoint, so website recovery remains held until a compatible accepted runtime is restored.

## Verification scope

Full `npm run verify`: 1,646 server tests, 148 script tests, lint/type/build, contract audit, secret/client scans, complete 85-asset public reference audit and two read-only public canaries passed. Independent final review passed. Focused coverage includes concurrent one-allocation admission, wrong-scope denial, asymmetric replay, uncertainty quarantine, expiry between provider commands, close/token rotation, and an actual SQLite/D1-backed frozen HTTP response with zero database changes. These are synthetic provider tests; live provider issuance, mail delivery and multi-isolate acceptance remain unproven.

`docs/context72-production/license-pass-cap1-pilot-delta.json` binds the four runtime changes to deployed production hashes. Historical preservation manifests are unchanged; the supplementary graph test admits only this scoped delta.
