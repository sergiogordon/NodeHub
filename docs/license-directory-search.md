# Account-wide license and group search

## Interactive lookup

Nonempty alias/ID queries without advanced inventory filters now use a separate
provider-filtered lookup in `server/license-lookup.mjs`. Each lookup fetches at
most 20 rows from `licenses_get_licenses` using the `search`, `isLeased`, and
`isBound` fields observed in the public portal client. Unlike the paged body in
`docs/backend-requirements.md`, these filter fields are **not yet confirmed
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

NodeHub keeps table rendering paginated, but a license query is no longer
limited to the currently visible provider page. A first account-wide browse or
query for an authenticated account builds a short-lived server-side directory from the
verified `licenses.list` pages, using `take=100` with a maximum concurrency of
four. The provider-reported total is reconciled before the index is marked
complete; missing, duplicate, substituted, or drifting pages fail closed.

The directory is keyed by the authenticated subject and wallet. The browser
can send only a bounded query, page, page size, leased-only flag, and
allowlisted status/boolean filters. It cannot
choose an owner, subject, wallet, or tenant. Search uses a last-four suffix
index plus trigram candidates for alias, license ID, node, device, and flag
reason lookups. Results stay capped at 100 rows per browser response, with a
source page recorded at the existing 20-row detail boundary so a selected
result can be re-read safely by the existing ownership checks.

The Licenses inventory warms the directory on authenticated browse, so its
headline totals and status facets are account-wide even before a query is
entered. Nodes, Dispenser, and Messages warm it when a query is entered; their
default views stay on the already-loaded provider page to avoid an unnecessary
full scan. Every query still searches the complete account index.

The following surfaces use the directory:

- Licenses inventory
- Nodes fleet performance
- Dispenser inventory
- Messages license target picker

The search response includes account-wide counts for all, reporting, leased,
bound, flagged, and in-transit records. Status and advanced inventory filters
are applied server-side before pagination, so a filtered page is not silently
limited to the currently rendered rows. The browser still receives at most 100
records at a time.

The indexer first requests the largest supported page. If the provider returns
the observed 20-row boundary instead, NodeHub adapts to that effective page
size before fetching the remaining offsets; this prevents a provider-side page
cap from creating false gaps in the complete snapshot.

Groups use a separate account-scoped cache populated from the complete
provider group catalog. Opening or filtering groups does not trigger a 5,005-
license scan. Group actions remain read-only until the provider write contract
and post-write behavior are verified.

The current cache is process-local with a 120-second TTL and bounded account
capacity. That keeps repeated searches fast on a warm BFF while avoiding
persisting provider license data by default. A multi-instance deployment
should replace this cache with an encrypted, tenant-scoped shared snapshot or
cache; the same completeness, subject binding, and fail-closed rules must be
preserved. A verified alias write invalidates the account directory after its
single provider attempt so a subsequent search rebuilds from fresh data.
