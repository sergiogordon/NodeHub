# Account-wide license and group search

## Interactive lookup

Nonempty alias/ID queries without advanced inventory filters now use a separate
provider-filtered lookup in `server/license-lookup.mjs`. Each lookup fetches at
most 20 rows from `licenses_get_licenses` using the `search`, `isLeased`, and
`isBound` fields observed in the public portal client. Unlike the paged body in
`docs/architecture/backend-requirements.md`, these filter fields are **not yet confirmed
against a live authenticated response**; live acceptance is still outstanding.
It does not build the fleet index. The short-lived cache and in-flight requests
are keyed by tenant, authenticated subject, wallet, and query. Failed requests
are not cached; alias writes invalidate both paths.

The provider filter is a fast path, not the guarantee. The account's membership
list is read once per account and joined by exact license ID, because captured
`licenses.list` rows do not carry the bound/leased flags at all. Requested exact
filters are then re-applied locally, so a provider that ignores them cannot
present an unleased license as a messaging target; rows dropped that way make
the provider total untrustworthy, so it is reported as null. `search` remains
provider-side because it is a fuzzy match this layer cannot verify.

Filtered responses do not prove global facet totals, so unavailable counts are
null. Provider latency and filter behavior still require live acceptance.

Selected license details are reread by exact `licenseId`, not their former
inventory page. Fresh membership, explicit owner wallet, active lease, and
conversation checks remain required.

## Full inventory and advanced filters

The index behavior below applies to browsing and queries with advanced filters,
not to the interactive lookup described above.

The Licenses workspace requests an authenticated inventory snapshot. On the
durable Cloudflare path, the server first seeds a complete identity catalog from
the verified whole-account `licenses.ids` read, so every owned ID and alias can be
searched immediately. That seed is marked `detailsComplete: false`; the
verified `licenses.list` pages then build a detailed replacement behind it. The
replacement probes the largest contract-supported page first and adapts to the
provider's effective page cap (falling back to the captured 100-row size) with a
maximum concurrency of four. It reconciles the provider-reported total before
promoting the replacement. Missing, duplicate, substituted, or drifting pages
fail closed. If neither a trusted seed nor a complete snapshot exists, a durable
directory answers with `building` progress while the next bounded invocation
resumes the walk; no partial list prefix is presented as a complete account
inventory.

The directory is keyed by the authenticated subject and wallet. The browser
can send only a bounded query, page, page size, leased-only flag, and
allowlisted status/boolean filters. It cannot
choose an owner, subject, wallet, or tenant. Search uses a last-four suffix
index plus trigram candidates for alias, license ID, node, device, and flag
reason lookups. Results stay capped at 100 rows per browser response, with a
source page recorded at the existing 20-row detail boundary so a selected
result can be re-read safely by the existing ownership checks.

The Licenses inventory renders every record in the complete snapshot. Search,
status filters, sorting, selection, and CSV export all run locally across the
full loaded set; there is no Licenses-table pagination. The browser keeps the
last complete snapshot visible while a resumable build or an explicit refresh
is in progress. Nodes keeps the provider's current returned page as its default
scope, uses the directory only for an explicit alias/ID/node/device search, and
offers its own on-demand ownership-checked full-fleet scan. License Pass reads
the same complete snapshot as Licenses and no longer loads the 20-row paginated
catalog; it falls back to the directory search only when no snapshot is
available. Messages is inbox-first: the directory search is the primary way to
find an operator by alias or license ID, and the provider's current returned
page is demoted behind a "Browse leased operators" disclosure as a fallback
when the operator would rather page through the account.

The following surfaces use the directory:

- Licenses inventory
- Nodes fleet performance
- License Pass inventory
- Messages inbox search (the paged picker is a browse fallback)

The snapshot response includes the projected licenses, account-wide summary,
groups, activation-credit balance, `providerTotal`, and `indexedAt`. Its
coverage state is explicit, so the client can distinguish a complete snapshot
from a resumable build. Search responses for the other workspaces continue to
include account-wide counts for all, reporting, leased, bound, flagged, and
in-transit records and remain capped at 100 records per browser response.

### Snapshot route

`GET /api/licenses/inventory` answers the complete inventory. It is
authenticated and account-scoped exactly like the search route: the account is
the session's own subject and wallet, the client cannot name one, and the
session is resolved again after the account-wide read so a build that outlives
its session is refused rather than answered.

The only accepted parameter is `refresh=1`, the guarded rebuild the **Refresh
inventory** action sends. Every other value - `refresh=true`, `refresh=0`, a
repeated parameter, or any unknown key - is a `400`
`LICENSE_DIRECTORY_QUERY_INVALID` before the provider is read. An ordinary
request with no parameter is the cheap read: the stored snapshot, or a build
already in flight. On the durable path `refresh=1` skips the freshness shortcut
even while the snapshot is inside its TTL and rebuilds the replacement slot, so
a snapshot serving the answer is never dropped while its replacement is built.

The response's `licenses` array is the whole projected row set rather than one
page, `counts` is the facet summary of those rows, and `coverage` is the same
shape the search route publishes: `complete` with `indexedCount`,
`providerTotal`, `indexedAt`, and an `indexing` progress object when a
replacement is underway. A membership seed also carries `detailsComplete: false`
until detailed list rows are promoted; its identity rows remain usable for
browsing and ID/alias search, while health/device facets and License Pass stay
behind the completeness gate. Only when no trusted seed exists does the route
return `building` with `indexedAt: null` and an empty `licenses` array. The
provider-reported summary and activation-credit balance are read beside the
index; if either fails, the envelope is `partial` with that source marked
`error` and the complete rows are still returned, because a missing auxiliary
read is not an empty fleet.

The indexer first requests the largest supported page. If the provider returns
the observed 20-row boundary instead, NodeHub adapts to that effective page
size before fetching the remaining offsets; this prevents a provider-side page
cap from creating false gaps in the complete snapshot.

Groups use a separate account-scoped cache populated from the complete
provider group catalog. Opening or filtering groups does not trigger a 5,005-
license scan. Group actions remain read-only until the provider write contract
and post-write behavior are verified.

The browser keeps one complete snapshot per authenticated identity in memory
for seven days. It deliberately does not use `localStorage` or
`sessionStorage` for account-scoped license records. Dashboard Refresh only
reloads volatile performance and pending-reward overlays; **Refresh inventory**
is the explicit action that invalidates the static snapshot and starts a guarded
rebuild. A confirmed alias write also invalidates the snapshot. The BFF keeps
the existing short server-side directory deduplication and durable resumable
index; the client cache is the layer that prevents an ordinary refresh from
re-downloading the catalog.

The Licenses selection is a **Prepare distribution** handoff: the chosen license
IDs, tagged with the identity that prepared them, live in dashboard app state
and are re-checked against the current snapshot when License Pass opens. The
handoff is deliberately in-memory, so it does not survive a full reload and a
different account never inherits another account's selection; opening License
Pass directly still works through its own search. Because License Pass reuses
the snapshot, the paginated `licenses` catalog read now mounts only for
Messages.

Uptime, reward windows, leased/bound/flagged stage state, and pending rewards
are joined by license ID from the complete fleet-performance and pending-reward
reads. Alias, node/device metadata, split, lease dates, attestation, and last
check-in remain snapshot fields. The table labels last check-in as snapshot data
so its possible seven-day age is visible to operators.
