# Page walkthrough

Observations from the signed-in portal, 15 November 2026. The account identity was not independently confirmed. Values are a point-in-time view, not a live inventory.

## Homepage
License cards: 5,005 total, 3,669 leased, 3,332 bound. Earnings Today and Last 7 Days; total network incentives; news. Exact count definitions and relationship to list grouping were not confirmed.

## Licenses
Licenses and Groups tabs; search; Select Mode; Move; list cards with alias or shortened ID, uptime and minimum uptime, sometimes device. Observed group header `LICENSES · 354`, page 1 of 18, 20 shown. This group count is not necessarily the account total. Search semantics, filters, select-all scope and maximum selection were not established.

Selecting one item exposed Settings, Lease Codes, Extend and Revoke as enabled buttons. No bulk action submitted. A selected detail had Overview, Activity, Lease and Settings tabs. Overview showed incentives and today, last 7 days, last 30 days uptime; it explicitly says uptime is computed in UTC. That record showed 0% today and last 7 days but 66.03% last 30 days; it was not eligible for dormant testing. Lease said no active lease and offered Generate a Lease. The dialog displayed 45% UNO / 55% ULO, 12 months, 60% minimum uptime, marketplace visibility off, and Generate Lease. Closed without submission. Settings showed alias, group, share, duration, minimum uptime, marketplace visibility and a reset control. Alias editor showed 0/24 characters and Save; closed without saving.

## Statistics
Overview, Generated Incentives, Account and Licenses sections; 24H, 7D, 30D, 90D and All; Export CSV. Overview displayed available, total, today, 7-day, 30-day, average/day, best day, streak and allocations loaded, plus daily, cumulative and activity charts. 90D selected at observation. Other sections were not inspected.

## Settings
Observed Wallet Settings, Email, License Activation Credits, Notifications, Communication, Banned ULOs, Identity Verification, Accounting, Support, Legal and account management. The accounting panel contains invoice identity and billing address controls. No fields were modified. API-key and webhook capabilities were not established.

## Unfinished
The page and modal survey, captures, filter checks and account identity confirmation were expanded in the observations below. Complete element-to-request mapping, full-page redacted captures, exhaustive history and systematic per-page console capture remain unfinished.

## Additional read-only observations

The list filter dialog had Lease: All, Not Leased, Awaiting Claim, Leased, Leased No Device, Leased Device Bound; Grouped: All, Grouped, Ungrouped; Attestation: All, Attested, Unattested, Unknown; Flagged: All, Flagged, Not Flagged. At entry Not Leased and Not Flagged were selected, explaining why 354 did not match the account total. Applying Awaiting Claim with the same flagged filter showed 982; original filter was restored. Sort options were Default, Uptime Low to High, Uptime High to Low. No exhaustive filter combination test was conducted.

Select All presents two choices: 20 on this page or 351 across all pages, while the filtered list showed 354. A later set comparison found all 351 all-page IDs in the 354-row list and three omitted rows. Each had an expired lease window and retained a holder; all three were unflagged, and one had a bound device. One omitted item (`0x16…4b2f`) remained unchecked and the selection count unchanged when its checkbox was clicked; a neighboring item could be selected. The exact eligibility rule is not established. The observations were time-separated, not an atomic snapshot. Selecting an item enables all four toolbar actions, but each modal applies its own eligibility. For a no-active-lease item the bulk revoke dialog said none had active leases. For an Awaiting Claim item, bulk revoke offered an irreversible confirmation, while bulk Extend reported none had active leases to extend. No confirmation checkbox or final action was activated.

Bulk Settings and Create Lease Codes opened separate forms. Observed defaults in both: 50/50 split, 2 months, 30% minimum uptime, visibility off. The create dialog says it creates codes per selected license and skips already leased items; it has a distinct final button. Current client code includes per-license success/failure results, so partial results are possible in the client contract, though no bulk write was tested.

Statistics Generated Incentives showed daily and cumulative charts, top generating hours UTC, weekday and task breakdown. Account showed withdrawal aggregates, account age, email and verification state. Licenses showed total, leased, available, leased in 24 hours, bound, leased not bonded, flagged, generation over 24 hours/7 days/30 days, uptime statistics, status and utilization charts, and a searchable/group-filterable performance table with group, license, uptime and generated UPs for multiple periods. The numbers match the homepage's total, leased and bound at the observation time. Account identity was confirmed by the signed-in email, masked as s***@c***.us.

The `0x04…ae85` lease view briefly showed No active lease during loading, then displayed a lease ending 25 October 2027. This transient placeholder is not evidence of absence. The single revoke confirmation warned it permanently ends the license from the holder, displayed the masked license and expiry, and required an irreversible-action checkbox. It had no reason, refund or notification field. Closed without submission.

Pagination size menu offered 20, 50 and 100. A search for a four-character suffix returned two matches and sent the term in a fresh `licenses_get_licenses` request, showing server-side partial search for that sample; it does not prove which other fields are searchable. A synthetic nonmatching search showed “No licenses found / There are no licenses matching your search” and a Reset Filters button. Search was cleared; the original filters were retained.

The current bundle stores filter and sort state in localStorage under the names `filters/licenses` and `filters/licenses-sort`; page and pageSize use URL parameters. Search input is debounced 300 ms. The list query receives the flagged value, but the cross-page ID query is constructed without that argument, and the selection code builds the all-page set from its result. This is a confirmed client-side query difference, but the three omitted list rows were themselves unflagged, so flagged=true alone cannot explain the observed 354 versus 351 discrepancy. Review the actual selected set before a bulk operation.

Cross-tab check: with both tabs at the 354-item Not Leased / Not Flagged view, changing the first tab to Awaiting Claim produced 982 while the already-open second tab remained at 354. Reloading the second tab applied the stored filter and showed 982. The first tab was restored to the prior 354-item filter and the comparison tab closed. This demonstrates filter-state staleness across open tabs, not post-mutation data consistency.

## Portal and NodeHub point-in-time comparison

On 15 November, the portal Homepage and Statistics > Licenses showed 5,005 total, 3,669 leased and 3,332 bound; Statistics also showed 1,336 available and 175 flagged. In the already-open NodeHub Licenses view, its status filters showed 5,005 returned, 3,669 leased, 3,333 bound, 1,335 available, 1,672 unassigned and 175 flagged. NodeHub described a complete provider fleet scan received at 19:34 UTC and a separate inventory snapshot captured at 12:31 PM. The views were read sequentially rather than atomically, and “available” and “bound” definitions may differ. Thus the one-item differences warrant investigation, but do not establish a bug or identify the item.

For user-designated `0x01…2b42`, NodeHub showed Leased / Assigned, 0.00% uptime, 0.00 UNO for 30 days, and a last check-in of 55 days ago labeled snapshot; its lease end was 22 June 2028. This agrees with the portal's active lease and old validation indication, but the check-in is not independently established as a complete uptime record or proof of test ownership. It does not qualify the license for mutation under the plan.

The Statistics Overview displayed last-7-day incentives 42.72 and last-30-day 219.70, while the Licenses section displayed generated 7-day 43.99 and 30-day 221.62 at the same visit. The loaded client explains that the Overview first groups `statistics_incentives_daily` records by their date, sums `sumMicros` across buckets, and adds dates from UTC today minus 6 and minus 29 respectively. The Licenses cards instead display `ups7dMicros` and `ups30dMicros` returned by `statistics_fleet_summary`. The latter endpoint’s server-side scope and exact boundaries are unknown, so these separate calculations explain why the inputs differ but do not prove the cause of the numerical difference or establish an error.

On the user-designated active license, the Lease tab offered copy code, extension and revoke; Settings separately offered the customization form documented in `lease-lifecycle.md`. Its 12-month setting differed from the current two-year lease window. No form was submitted.


## Filter values and indicator

The current client presents one selection in each filter group; selecting All removes that group’s restriction from the client state. The list request receives the selected groups together, but the server implementation was not inspected, so an AND/OR claim about backend evaluation is not established.

| UI group | Client value sent to list |
|---|---|
| Lease | `not_leased`, `awaiting_claim`, `leased`, `leased_no_device`, `leased_device`; All omitted |
| Grouped | `isGrouped: true` for Grouped, `false` for Ungrouped; All omitted |
| Attestation | `attested`, `unattested`, `unknown`; All omitted |
| Flagged | `flagged: true` for Flagged, `false` for Not Flagged; All omitted |

The list also passes role, sort, page, page size and a debounced search. Cross-page all-ID lookup omits the flagged argument while passing lease, grouped, attestation and search. The observed selectable-set discrepancy is documented above and its server cause is unresolved.

With only Not Flagged active and the other groups on All, the list showed 4,830 records and the filter button had no blue indicator; reopening the dialog showed Not Flagged selected. Screenshots 24 and 25 record the control and dialog. The client computes the indicator from lease, grouped and attestation, omitting flagged. The original Not Leased / Not Flagged view was restored.

Current client code passes only `leaseState` from the visible list filters into the CSV export handler; the handler adds default activation and lease filter values and calls `export_licenses`. It does not pass the visible search, flagged, grouped, attestation, sort or pagination choices. The export was not run, so server-side export contents and any implicit restrictions are unverified. Do not assume a CSV matches the displayed filtered list without checking.


## Page selection mismatch explained

With the Not Leased / Not Flagged filter, the Select All menu offered 20 licenses on the current page. Selecting that option showed **18 selected**, with the two first-page rows omitted from the all-ID result left unchecked. Screenshot 26 shows the offered and resulting counts; the selection was cleared and Select Mode exited. No bulk action was opened or submitted in this check.

The current client adds page-row IDs to an internal selection, but derives the effective selected set by intersecting it with IDs returned by `licenses_get_all_ids` whenever that result is available. It uses that effective set for the counter and cards. This explains why a listed row omitted by the all-ID result cannot remain visibly selected and why selecting 20 page rows produced 18 effective selections. The reason the provider's all-ID result omitted those records remains unknown. The list and all-ID queries have a 120-second client stale time; this is a cache freshness setting, not a guaranteed polling interval or end-to-end consistency window.


## All-page scope with Not Flagged alone

With Lease, Grouped and Attestation set to All and Not Flagged selected, the list showed 4,830 licenses. Select Mode’s menu simultaneously offered 5,005 licenses across all pages, 175 more than the filtered list. The UI option was inspected but not activated; no bulk action was opened or submitted. Screenshots 25, 27 and 28 record the filter and counts. The client builds the all-page selection from an all-ID query that does not pass flagged, explaining the scope risk. The exact ID sets were not compared for this filter and the 120-second query cache may affect timing, so the observation alone does not identify which records are extra or prove their individual flag states. The original Not Leased / Not Flagged filter was restored.


A follow-up read-only comparison loaded the Flagged-only list and sampled its first 20 rows; all 20 response rows had `flagged: true`. After a reload, the UI-requested all-ID response contained 5,005 unique IDs, including all 20 sampled flagged IDs. The source constructs the all-ID query without the flagged filter, and the earlier Not Flagged-only view offered that all-page scope. Thus the evidence confirms that the unfiltered selection source can contain flagged records excluded by Not Flagged. The reads were sequential rather than atomic; the full 175-record flagged population was not compared. No all-page option or bulk write was activated, and the original filter was restored.
