# Live tests

The first live test has now been performed under the user’s revised instruction; see the live test section below. The following screening notes describe the state before that test. The one detailed license was excluded: although its list showed 0.00%, its 30-day uptime was 66.03%. No before/after mutation captures exist. No withdrawals or settings changes occurred. Dormancy, last activity, holder and earnings must be established for each candidate before any test.

## Candidate screening, 15 November

`0x11…dbe1`: 30-day card 0.00%, no active lease, activity empty, but View All explicitly said no uptime data and the analytics response was an empty array. Excluded: zero is a placeholder for missing data, not proof of inactivity.

`0x14…ed3f`: overview 0.00% for today, 7 and 30 days; displayed total incentives 0.00; the Lease tab after loading reported no active lease; Activity said none. History showed most recent visible uptime on 4 August, with a corresponding source date of 5 August, and the list response reported a last successful validation on 5 August. Screenshots 07–09 record the observed UI. The current client fills missing daily analytics with zero, and neither coverage nor the meaning of the validation field as last activity is established. Therefore this is an **unapproved candidate**, not proof that uptime was zero for over 30 days. No live change was made.

A third, `0x04…ae85`, was inspected for the read-only revoke dialog only. It had an existing unclaimed lease and was not selected for a live test. The initially displayed absence was a loading placeholder. Do not use a transient UI state as before-state proof.

The plan requires the complete read-only walkthrough and clear proof, including a last active date, before any write. Those conditions are not yet met. No lease, alias or settings write was performed.

`0x16…6822`: the 30-day card showed 0.00% and the lease read returned JSON null; the uptime history had 26 recorded entries, with the latest source date 6 March 2026, and none in the latest 30 days. The list row's `validationLastSuccessAt` was 28 February, *before* the later recorded uptime. It cannot be equated with a reliable last-active timestamp. Missing recent daily rows still lack a verified coverage meaning. This candidate was not approved or changed.


## User-designated license

The user supplied `0x01…2b42` after being asked for independent evidence of a dormant unleased test license. The portal showed a Galaxy A10 bound, a holder, an enabled Message ULO action, and an active lease from 22 June 2026 to 22 June 2028. The 30-day card displayed 0.00%; the latest returned historical uptime source date was 21 September 2026 and the list showed a last successful validation on 22 September. Missing recent daily records are not established as measured zero uptime, and neither timestamp alone proves a last-active date. The visible history displayed the source date as the prior local calendar day. Screenshots 20–22 document the history, active lease and extension dialog; no credential was retained.

This is not established to be an eligible unleased candidate. The plan excludes active redeemed leases with real end users. The user confirmed that both the device and ULO are their own test setup, and separately said they do not independently know when the device last ran or whether it has been continuously off for more than 30 days. Ownership therefore no longer blocks consideration, but the required dormancy proof remains absent. Its existing active lease also makes it unsuitable as the initial unleased creation test. No lease, extension, code, alias or settings change was made.

The designated license’s existing-settings editor was opened read-only and closed unchanged. It displayed a 12-month setting, while its current lease window spans two years. This is not a live terms-modification test and does not establish the effect of saving.


`0x19…ed9b`: screened read-only on 15 November. Overview showed 0.00% for 30 days, 0.00 today and seven-day incentives, and 1.57 total incentives. The settled Lease tab showed no active lease and its UI-requested lease read returned JSON null. The analytics response contained 79 historical records; its latest source date was 23 September 2026 and it contained **zero records**, rather than 31 measured zero rows, for 16 October–15 November. Missing-day meaning and a reliable last-active date remain unverified. This is an unapproved candidate and was not changed. The separate inherited-default form observation for this item is documented in gap-analysis.md.

`0x06…d829` and `0x15…5a42`: read-only detail navigation attempted on 15 November, but each remained in the loading view during the observation and no analytics response was captured. Neither candidate was screened for dormancy or approved. The list was restored; no mutation was made. This is an observation timeout, not evidence of zero uptime or a permanent provider failure.


A normal portal reload restored detail loading on 15 November. `0x06…d829` is the earlier 66.03% 30-day example: its response contained 24 positive-uptime records in 16 October–15 November, so it is excluded. `0x15…5a42` and `0x18…25f7` each showed 0.00% on the 30-day card and returned an empty analytics array over the requested history. They have no evidence of measured zero days or a last-active date and remain unapproved. No lease or settings changes were made.

`0x13…4746`, `0x15…d6cb` and `0x17…6f76`: the Not Leased list showed 0.00%, each detail showed 0.00% over 30 days and 0.00 total incentives, but each UI-requested analytics response was an empty array. No measured zero-day coverage or last-active date was established. These remain unapproved and unchanged; list categorization alone was not treated as a settled lease read.

Read-only candidate check, 15 November: `0x11…dbe1` showed 0.00% for the last 30 days, but View All explicitly reported no uptime data available. Its Lease tab showed no active lease after loading. No last-active date or measured 30-plus-day zero period was established, so it was not selected and no action was taken. This observation illustrates why the displayed percentage alone is insufficient.

## Revised instruction and selected test A

The user subsequently said the exact 30-day criterion is not required and asked for a real license test. Test A is `0x11…dbe1`: on 15 November its settled Lease tab said no active lease; Message ULO was disabled; overview showed zero total, today and seven-day incentives and a 0.00% 30-day card; View All said no uptime data. This is not proof of zero uptime or a last-active date. Before creation its alias was No Alias, no group was assigned, and its customized settings displayed UNO 45% / ULO 55%, duration 12 months, minimum uptime 50%, marketplace hidden. Existing read-only screens described above provide the before state; subsequent actions will be logged here.

### Live test A — 15 November

Created a lease once on `0x11…dbe1` with its existing 45% UNO / 55% ULO, 12-month, 50% minimum and hidden-marketplace settings. The portal saved license settings first (HTTP 200, true) and then created the lease (HTTP 200). The subsequent lease read returned start `2026-11-15 20:35:27 UTC`, end `2027-11-15 20:35:27 UTC`, 45% UNO and 50% minimum. The code was 36 characters and matched UUID syntax; its value was not saved.

Changed the per-license minimum setting from 50% to 51% (HTTP 200), then refreshed: the existing lease still read 50% and the code matched the original in memory. Thus this save changed the license setting but did not change this existing unclaimed lease's terms or code in the observed read. Restored the setting to 50%; UI showed all original customized settings. Set alias to `codex-test-20261115` (HTTP 200, true), then saved an empty alias; the portal again displayed No Alias.

Revoked the newly created lease once at 20:37:17 UTC. Confirmation warned that the action permanently ends the license from the current holder and cannot be undone. `licenses_end_license_lease` returned HTTP 200 and true. On reopening detail the previously cached active lease appeared briefly, then the settled view showed No active lease; the lease read returned HTTP 200 JSON null about 22 seconds after submission. This does not establish that the old code is invalid on redemption, because it was not redeemed. The initial test license is now back to no active lease with its original visible alias and settings; delayed checks are in progress. See `network/test-a-*-redacted.json` and screenshots 29–42.

At approximately 84 seconds after revoke, a fresh page load and selected-license read again returned HTTP 200 JSON null; the Lease view offered Generate a Lease. The portal did not offer a way to check the old code's redemption validity without attempting a claim. Screenshot 43 shows the follow-up view.

NodeHub's Licenses view after revoke showed `0x11…dbe1` as Unassigned / Unleased, but labeled its fleet scan as received at 19:34 UTC, before this test. That stale scan is consistent with the before and after state, and does not demonstrate that NodeHub observed the interim lease or the revoke.

At 316 seconds after revoke, a fresh selected-license read again returned HTTP 200 JSON null; the portal showed No active lease and offered generation. Screenshot 44 records that view. A 15-minute check remains.

A subsequent Statistics view showed 5,005 total, 3,669 leased, 3,332 bound and 1,336 available, matching the earlier sampled totals; flagged showed 174 versus 175 in the earlier sample. These are non-atomic observations, and no causal connection to the test or lack of other account activity is established. Statistics was not captured after every individual action.

## Bulk candidates before action

For the plan's two-item bulk test, `0x14…ed3f` and `0x13…4746` were checked on 15 November. Each displayed no active lease, a disabled Message ULO button, no alias or group, 0.00 total incentives and 0.00% 30-day uptime. The former has historical uptime but missing recent data, and the latter has an empty history; neither establishes measured dormancy. The user waived the exact 30-day requirement. Both showed customized per-license settings of 45% UNO / 55% ULO, 12 months, 50% minimum and marketplace hidden. Screenshots 45–48 record the original settings and lease views. The subsequent bulk test and cleanup are recorded below.

### Bulk creation and cleanup

The two selected IDs `0x13…4746` and `0x14…ed3f` were submitted once to `licenses_bulk_create_license_leases` with 45% UNO, 12 months, 50% minimum and hidden marketplace, matching their pre-test settings. HTTP 200 returned a success row for each requested ID; each had a code field. This shows complete success in this two-item case, not whether mixed success is atomic. The portal's result screen displayed both real codes in the computer-use accessibility output; they were not copied into the research files or redeemed. Their invalidation on redemption is not proven.

Each of those newly created leases was then revoked separately. Both revoke calls returned HTTP 200; their response bodies were not retained. Afterward, a fresh selected-license lease read for each returned HTTP 200 JSON null. Both Settings views again showed No Alias, no group and the original 45% UNO / 55% ULO, 12-month, 50% minimum, hidden-marketplace customized settings. Screenshots 50–55 and `network/test-bc-bulk-create-redacted.json` record the visible before/after and redacted bulk call. No pre-existing lease was revoked. Statistics and NodeHub were not sampled after every action.

At 928 seconds after test A's revoke, a fresh `get_lease_id_by_license` response again returned HTTP 200 JSON null and the Lease view showed No active lease. Screenshot 56 records the view. This establishes the observed readback through roughly 15½ minutes, not whether the old code would be rejected if submitted for redemption.

## Pre-existing test-device lease and replacement

The user explicitly requested testing a pre-existing lease and generating a new code after revocation. They previously confirmed that `0x01…2b42`, its Galaxy A10 and ULO are their own test setup. This is a fourth license, specifically requested after the earlier three-license run; no assumption of 30-day measured inactivity is made. Before revocation the settled lease read showed start `2026-06-22 15:59:01 UTC`, end `2028-06-22 15:59:01 UTC`, UNO 45% / ULO 55% and 60% minimum. Its existing per-license defaults displayed 12 months, 45% UNO, 60% minimum and marketplace hidden. The maximum in the creation form is 12 months, so a replacement cannot reproduce the original June 2028 end date in one creation. Screenshot 57 shows the pre-existing lease without revealing its code. The old code is being compared in memory only, not saved.

The portal revoked the pre-existing test-device lease once; `licenses_end_license_lease` returned HTTP 200 (response body was unavailable after navigation). A fresh selected-license lease read returned HTTP 200 JSON null approximately 22 seconds later, and Message ULO became disabled. Immediately afterward a replacement was generated with 45% UNO / 55% ULO, 60% minimum, 12 months, marketplace hidden. The settings save returned HTTP 200 true, creation returned HTTP 200, and the fresh lease read returned start `2026-11-15 21:00:08 UTC`, end `2027-11-15 21:00:08 UTC`. The new code differed from the old one when compared in memory; neither value was saved. The post-creation selected-license data showed null holder, device ID and device name, so the previous device binding was not carried forward in this read. At that point the replacement was left active for the user; it was later revoked as documented below. It was not redeemed or bound in this research. Screenshots 58–61 and `network/test-existing-replacement-redacted.json` record the redacted sequence. The original two-year lease cannot be restored by this flow; the replacement ends seven months earlier than the original end date.

This confirms that a new, different credential can be issued after an existing bound test lease is revoked. It does not prove the old code is rejected if submitted; no claim was attempted. Because the replacement was created immediately after the null read, this run did not measure a 1-, 5- or 15-minute empty-lease interval for this license. The previous isolated test covered those intervals for an unclaimed lease.

A later full-page reload and fresh selected-lease read returned HTTP 200 and the same replacement code, the 60% minimum and the 15 November 2027 end date. At that point the new lease remained in the portal, which offered Copy Lease Code; it was later revoked as documented below. No code was disclosed in the research output.

## Replacement lease cleanup — 15 November 2026

At the user’s explicit request, only the replacement lease on `0x01…2b42` was revoked. Before the action, a fresh selected-license read matched the previously recorded replacement: start `2026-11-15 21:00:08.114714 UTC`, end `2027-11-15 21:00:08.114714 UTC`, UNO 45% and minimum uptime 60%. Screenshot 63 records the before view.

One `licenses_end_license_lease` request targeted the selected license and returned HTTP 200. Two subsequent fresh `get_lease_id_by_license` reads returned HTTP 200 JSON null, observed at `21:52:11.388 UTC` and `21:53:05.631 UTC`, 54 seconds apart. The settled detail view showed No active lease (screenshots 64–65). The license also appeared as the sole matching row under the portal’s `not_leased` filter; its list response reported null lease holder, lease start, lease end and device ID (screenshot 66). No new lease, alias or terms change was made, and no other license was touched during this cleanup. A null read does not independently prove code rejection on claim.
