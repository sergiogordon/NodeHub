# License index measurements

The inventory now downloads the account catalog, polls a compact index-progress
response, and downloads the replacement catalog when it is complete. Progress
reads do not fetch groups, activation credits, or provider summaries. The shared
directory hook uses the same progress response while awaiting metadata. An
inventory build already requested by the operator stays mounted across page
navigation for that authenticated identity.

The D1 adapter writes changed chunks and state instead of rewriting every
accumulated chunk on each flush. Its persisted baseline advances only after a
successful write. Reset generations prevent an in-flight flush from clearing a
newer reset. Unchanged stored views and their search indexes are reused.

`0011_license_index_coordination.sql` adds account build leases and state
revisions. An isolate acquires a 45-second lease before building, reloads the
durable prefix, and flushes before releasing ownership. Each write batch asserts
that ownership inside its transaction; an expired or invalidated builder cannot
overwrite a newer generation. Reads check a small revision before reusing an
in-memory catalog. State and chunks are read in one transaction when it changes.
Build segments stop starting new provider batches after ten seconds and reserve
four additional requests for coordination. Alias invalidation revokes ownership
and removes the obsolete generations atomically.

The durable catalog now matches the client's seven-day retention policy rather
than rebuilding on navigation after two minutes. Explicit inventory refresh
persists a refresh marker before answering and keeps the previous snapshot
visible. Check-in/health values retain their snapshot timestamp; live fleet
analysis remains separately requested. Storage sweeps at eight days.

## Controlled benchmark

Run `node scripts/license-index-benchmark.mjs --progress` on Node with
`node:sqlite`. Without `--progress`, the harness uses the original full-snapshot
polling protocol. To reproduce the original baseline exactly, run the harness
against commit `700039f3722aa3ac26c6d9d9ca64433c59e73a4d` with the original
directory and D1 adapter.

Both measurements use 5,005 synthetic licenses, a 100-row provider page cap,
80 ms latency per provider read, 10 ms per SQLite batch, and three cold runs.
The original client polling delay is 1,500 ms; compact progress supplies its own
250 ms interval. Provider concurrency and page size are unchanged.

| Metric | Original | Compact progress + changed chunks |
| --- | ---: | ---: |
| Complete index observed | 4.83–4.87 s | 1.91–1.99 s |
| Initial catalog | 0.20–0.21 s | 0.16–0.20 s |
| Warm exact alias query | <1 ms | <1 ms |
| Provider reads | 55 | 55 |
| Serialized response bytes | 2,419,779 | 1,337,385 |
| Bound database-write bytes | 3,262,199 | 2,396,303 |
| Database write statements | 129 | 108 |

Raw results are in `license-index-baseline.json` and
`license-index-progress.json`. Provider milliseconds are summed across concurrent
requests and are not elapsed time. Payload bytes exclude HTTP headers and
compression. Write bytes measure bound arguments, not Cloudflare billing units.

These results measure polling and persistence overhead with a controlled provider;
they do not establish production latency or reduce the number of provider pages.
They exclude HTTP transport and browser rendering. A separate browser check with
a synthetic 5,005-row response displayed the inventory in approximately 0.66 s
and allowed alias filtering while details were pending.

## Verification boundaries

The coordinated implementation passed `npm run verify` (1,036 server/client tests and
112 script tests), typecheck, lint, and `git diff --check`. Focused tests cover
compact progress, session ownership revalidation, malformed progress, persisted
delta retries, resets during writes, and the existing fresh-isolate resume path.

`server/storage/license-index-coordination.test.mjs` additionally verifies
independent builder deduplication, exact resume offsets in a fresh isolate, late
expired-writer rejection, concurrent invalidation, revision changes with equal
timestamps, forced-refresh marker durability, and 5,005 licenses with oversized
probe refusals inside the request budget. Live provider timings and production
deployment are not established by the controlled benchmark.

A separate local workerd/D1 run exercised the actual Worker binding API with
two independent directory/store instances. It returned 5,005 initial and final
rows, complete metadata, and exactly 51 distinct 100-row page reads (last offset
5,000). This checks D1 lease, `RETURNING`, and transactional batch behavior in
workerd; per-invocation budgeting is covered by the separate metered test.
