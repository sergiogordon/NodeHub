# Revoke — 15 November 2026

No revoke was executed. On a fully loaded Awaiting Claim license, the Lease page stated that revoke ends the active lease immediately and cannot be undone. Its dialog said: “This action will permanently end this license from the current holder. This cannot be undone.” It displayed the masked license and expiry, required an irreversible-action checkbox, and offered no reason, refund or notification field. Closed unchecked. Screenshot: `screenshots/10-single-revoke.jpg`.

Bulk revoke said “This will revoke leases on 1 license. This action cannot be undone,” listed the masked target and required an irreversible-action checkbox. For an unleased selection it reported none had active leases; for an Awaiting Claim item it allowed the confirmation. The bundle filters ineligible entries and shows individual success and failure results. No bulk write was submitted. Screenshot: `screenshots/11-bulk-revoke.jpg`.

Current public bundle source identifies POST `/rest/v1/rpc/licenses_end_license_lease` with `{licenseId}` and bulk `/rest/v1/rpc/licenses_bulk_end_license_leases` with `{license_ids}`. Source is not proof of provider side effects. The effect on code validity, notification, cooldown, earnings and later reuse remains unknown.

PR #169 uses the single RPC and a fresh readback before local release, but its definition of ended has an incomplete-data risk described in gap-analysis.md. It also treats a window that has ended as gone; this research did not prove code invalidation at expiry. The PR description says the feature defaults off and migration 0055 was not applied at the time of its description; current deployment state was not checked.

The current bulk-revoke client maps per-item `license_id`, `success`, and `error` and derives its counts from returned rows. A nullish response is normalized to an empty array, and the inspected request-error catch returns the dialog to confirmation. It does not prove a complete outcome for each submitted target; reconcile missing or uncertain responses with independent reads. No live bulk revoke occurred. See lease-lifecycle.md.

## Live test A (15 November)

On user-authorized test `0x11…dbe1`, the portal's revoke RPC returned HTTP 200 and true. The previously cached lease briefly appeared on reopening, then a settled lease read returned null and the UI displayed No active lease, approximately 22 seconds after submission. The code was not redeemed or exposed; invalidation is not established. See `live-tests.md` for the test, terms, cleanup and follow-up observations.

The test A selected-license read returned null again at approximately 84, 316 and 928 seconds after revocation. Two additional leases created in the bulk test were separately revoked and each subsequently returned null. These observations do not establish code rejection on claim, notification or a general cooldown rule.

## Pre-existing bound test lease and replacement

At the user's explicit request, the user's own `0x01…2b42` lease was revoked (HTTP 200; response body unavailable) and a fresh lease read returned null about 22 seconds later. Its original window ended 22 June 2028. A replacement creation then succeeded, produced a distinct code and a new 12-month window ending 15 November 2027, preserving the 45% UNO share and 60% minimum. The selected-license response after creation had no holder or device; the old Galaxy A10 binding was not carried over in the observed read. The new lease was initially left active without redemption; it was later revoked at the user’s explicit request, with two null lease reads 54 seconds apart. Old-code rejection and holder notifications remain untested. See `live-tests.md` and the redacted network sample.
