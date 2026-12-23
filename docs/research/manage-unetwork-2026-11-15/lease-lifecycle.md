# Lease lifecycle — partial

A license is the operator's underlying managed item. A lease is a provider record associated with a license; the portal can expose a lease credential for a user to claim. Exact relationships, redemption and lifetime rules are not established by this run.

Today the selected unleased license's UI offered generation with share, duration, minimum uptime and marketplace visibility. The dialog was closed without submitting. Historical repository evidence (provider-lease-code-contract.md, dated 17 September 2026) describes a captured generation sequence: POST `licenses_save_license_settings` with `leaseDefaultDurationMonths`, `leaseDefaultMinUptimePercentage`, `leaseDefaultSharePercentage`, `licenseId`, `marketplaceOn`; then POST `licenses_create_license_lease` with `durationMonths`, `licenseId`, `minUptimePercentage`, `sharePercentage`; then POST `get_lease_id_by_license` with `licenseid`. That historical capture described start/end timestamps and a credential in readback. It is not proof the current portal bundle has not changed.

```mermaid
stateDiagram-v2
  [*] --> NoActiveLease: settled read reports null
  NoActiveLease --> LeaseReported: licenses_create_license_lease (historical capture)
  LeaseReported --> AwaitingClaim: portal category observed, mapping unknown
  AwaitingClaim --> UnknownAfterClaim: licenses_claim_lease (client source; not tested)
  LeaseReported --> UnknownAfterRevoke: licenses_end_license_lease (live test; subsequent read null)
  AwaitingClaim --> UnknownAfterRevoke: licenses_end_license_lease (one test; code invalidation unknown)
  LeaseReported --> UnknownAfterExpiry: time passes (server behavior unknown)
  LeaseReported --> UnknownAfterSettingsSave: licenses_save_license_settings (effect unknown)
  LeaseReported --> UnknownAfterExtension: lease_extension_extend (client source; not tested)
```

Code format, single use, expiry before claim, terms modification, notifications and post-revoke behavior remain unconfirmed. The diagram deliberately uses unknown states rather than inventing transitions.

## Current client inspection

The 15 November public bundle names bulk create and bulk end RPCs and shows a per-license result list for bulk create, with skip and failure counts. The single form obtains terms before the final Generate Lease control. Its current client source keeps separate `get_lease_id_by_license` and list reads. In the portal one Awaiting Claim item displayed an active lease and a copy-code control; it did not show the credential itself. The revoke confirmation offered to end it. No evidence establishes whether modifying license defaults changes an existing lease, when a code ceases working, or how soon the license can be safely issued again.

The detail view can transiently show No active lease before its asynchronous lease query completes. Treat loading and failed or absent results as unknown until a settled response is confirmed.

## Public provider context

Unetwork describes the UNO role as managing a node and its licenses, and the ULO role as operating licenses on devices; a single ULO account can manage multiple licenses, each on an individual device. Its public site describes digital leases as setting reward-sharing terms in advance. These broad descriptions do not resolve code reuse, timing or revocation semantics. Sources: [Unetwork accounts and roles](https://unetwork.io/learn/accounts-kyc-attestation) and [Unetwork home](https://unetwork.io/).

A license visible under Awaiting Claim on 15 November had a lease start displayed as 25 October and end as 25 October 2027. This one observed record demonstrates that a lease window can already be running while the list categorizes it as awaiting claim. It does not by itself prove the exact creation time, whether redemption can change the window, or all code-expiry rules. The observed selected-license response shape contains `startAt`, `endAt`, `leaseCode`, `sharePercentage`, and `minUptimePercentage`; credential values were not saved (`network/lease-read-schema.json`).

Current client form analysis (`index-BksgcHWe.js`, observed 15 November): percentage sliders use integer steps from 0–100; duration uses 1–12 months. The value called `sharePercentage` is displayed as the Node Operator percentage, with Lease Operator displayed as 100 minus that value, despite the nearby label “Share % (ULO).” When marketplace visibility is turned on, the client clamps the Node Operator value to at least 50. Defaults in the shared form are 50/2/30/false if no initial values are supplied. On individual generation, the client first saves the selected license settings and only on success invokes lease creation; a settings success followed by creation failure can leave persisted defaults. These are client-code findings, not a successful mutation observed in this run.

**Inherited-default discrepancy:** an observed wallet-inherited license showed 12 months, 55% minimum uptime and marketplace visible in Settings, while its generation form opened at 2 months, 30% and visibility off. The per-license settings RPC returned an empty array. The current generation branch falls back to literal form defaults in that case; NodeHub's wallet fallback can therefore differ. The form was closed without submitting. See `gap-analysis.md` and screenshots 18–19.


## Extension dialog observation

On the user-designated active lease `0x01…2b42`, the read-only extension dialog offered a 1–12 month slider, initially 1 month, and previewed the resulting end date. It was closed without extension. The dialog does not establish approval, timing, holder notification or provider-side behavior. See screenshot 22.


## Existing active lease versus license settings

For `0x01…2b42`, the settled Lease tab displayed a 22 June 2026–22 June 2028 window, 60% minimum uptime and 45% UNO / 55% ULO, with Copy Lease Code, Extend Lease and Revoke. It did not show a direct share or minimum-uptime edit action in that view. The separate Settings tab showed customized license settings of 45/55, **12 months**, 60% minimum and marketplace hidden. Its Edit control opened “Customize License Settings” with sliders for share, duration and minimum uptime, a marketplace switch and Save, with no warning in the opened form explaining whether edits would affect an existing lease. The form was closed without changing controls or saving. Screenshot `23-active-license-settings.png` shows the modal; it contains no credential.

The 12-month setting and two-year current lease window are distinct observations. They show that one must not infer the current lease window from the settings duration. They do not establish how the historical window was created, or whether saving new settings would change current lease terms or code. Source inspection identifies `licenses_save_license_settings` for this form; effect on an existing lease still requires an eligible controlled test or authoritative provider documentation.


## Bulk result and eligibility handling — client source only

In the loaded `index-BksgcHWe.js`, bulk create and revoke filter the selected IDs against the all-ID records using a predicate: when `leaseState` is present it is considered leased unless equal to `not_leased`; otherwise `isLeased` is used. Create sends the complement, revoke sends the matching records. Bulk extend uses `isLeased` alone. If the all-ID data is unavailable, these modal functions fall back to the selected IDs. These are client decisions, not a provider guarantee or proof that every lease state is safe. An Awaiting Claim item was offered for revoke but excluded from extend in the earlier UI check, consistent with those differing checks.

Bulk create invokes one RPC with both proposed lease terms and matching default-setting fields. Its client maps each returned row's `license_id`, `success`, `lease_id` and `error`; it treats `lease_id` as the displayed lease code and offers copy or CSV export. Bulk revoke maps `license_id`, `success` and `error`. Both adapters turn a nullish data response into an empty array; the UI counts successes and failures from returned rows and does not establish that each submitted ID received an outcome. The revoke handler returns to confirmation on a thrown request error without a detailed error in the inspected handler. Bulk extend displays the returned `extendedCount`, defaulting it to zero if absent, rather than individual per-license outcomes. These descriptions are source-derived; no bulk write or result was observed.

A result row's field name `lease_id` is treated as a code by this UI, but its format, validity and relationship to the separate selected-license code read remain unverified. Do not export or retain real codes in research. Reconcile every intended ID against returned outcomes and independent post-action state; missing results or a timeout are unknown rather than failure or success.


## Claim path and code syntax — client source only

The loaded client contains an unauthenticated ULO entry route `/auth/ulo-lease`: its input is trimmed and validated against the shape of a canonical UUID, 36 characters including four hyphens, with case-insensitive hexadecimal digits in an 8-4-4-4-12 pattern. This is an input-side rule for that entry point, not proof of the format or validity of every provider-issued code, and no real code was copied or recorded. A signed-in ULO claim form also has an Enter Lease Code field; the inspected handler checks that it is nonempty and submits its value as `licenseLeaseId` to POST function `/functions/v1/licenses_claim_lease`, optionally with a challenge header. On reported success it navigates to Licenses. Server validation, one-time use, expiry, and device binding effects remain unverified.

The unauthenticated route stores the supplied value in the client’s claim context before moving to sign-in options. The inspected claim context can automatically invoke the claim function after authentication when a stored lease value is present. Thus entering a real code and then signing in is potentially a mutation; do not use it for a read-only status check. This was established from client source only; neither entry route was exercised and no claim or challenge was performed.

## Published mobile guide (supporting context)

Unetwork's [April 2026 user guide](https://storage.googleapis.com/unetwork-io/UNETWORK%20USER%20GUIDE%20APR%202026.pdf) depicts a license operator entering a private lease code before signing in and describes codes as coming from a node operator or marketplace (pages 9–11). Its sample UNO license view also shows inherited wallet settings that can be overridden per license, and a revoke control (page 14). This is documentation of the illustrated mobile flow, not evidence of the current web portal's post-redemption effects, code lifetime, single-use behavior, or revocation consequences. No code was entered.

## Observed live creation and per-license settings change

On `0x11…dbe1`, after the user relaxed the exact inactivity requirement, a single creation with 12-month, 45% UNO and 50% minimum terms returned a lease starting at creation and ending one year later. The observed credential matched 36-character UUID syntax; it was not recorded or redeemed. Raising the license's minimum setting to 51% did not change the existing lease's 50% minimum or its code on a fresh read. The setting was restored. Revoke returned success and a later lease read returned null. This one unclaimed lease does not prove behavior after redemption, for every license, or code invalidation. See `live-tests.md`.

## Live revoke and reissue of a pre-existing bound lease

For the user's own previously bound test device, an end-lease call returned HTTP 200, the selected-lease read then returned null, and immediate replacement creation succeeded with a different code. The post-creation selected-license record had null holder and device fields. The replacement began immediately and had a 12-month end date, shorter than the original two-year lease's remaining end date; code claim, device rebinding and rejection of the old code were not tested. See `live-tests.md`.
