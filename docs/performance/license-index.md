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
They exclude HTTP transport and browser rendering. The browser half is measured
separately, below.

## Browser check

`python3 scripts/license-inventory-browser-check.py` (wired as
`npm run test:browser:licenses`) drives the built page against a local fixture
BFF at 375, 768, 1280 and 1440 px. It serves a synthetic 5,005-license account
through the inventory, index-progress and directory-search routes and exercises
three arrangements:

  * `cold` - nothing complete is stored, so the read answers a contiguous
    500-row prefix under a `building` coverage and the page polls until the
    row-complete snapshot lands;
  * `refresh` - a complete snapshot inside its refresh interval is served as-is
    while the replacement builds beside it, reported through the compact
    progress route;
  * `shared` - Nodes, Messages and License Pass read the same account index, so
    a build in progress has to be named as progress rather than rendered as an
    empty account, and a page holding a complete snapshot has to keep filtering
    locally instead of waiting for the index.

Each width asserts that the prefix paints rows before the account-wide snapshot
lands, that the partial answer is labelled with the provider's own total rather
than an account-wide count it has not read, that virtualization keeps fewer than
60 rows mounted, that the layout stays inside the viewport, and that Nodes shows
`Indexing 500 of 5,005 licenses… current rows remain visible` over the rows
already on screen instead of the empty-fleet copy. Reported milestones, in
milliseconds:

| Scenario | Measure | 375 | 768 | 1280 | 1440 |
| --- | --- | ---: | ---: | ---: | ---: |
| cold | first row mounted | 473 | 452 | 463 | 463 |
| cold | account-wide snapshot complete | 2,016 | 2,012 | 2,009 | 1,996 |
| cold | alias search inside the 500-row prefix | 27 | 60 | 41 | 26 |
| cold | warm alias search over 5,005 | 79 | 89 | 90 | 92 |
| cold | warm license-ID search over 5,005 | 12 | 9 | 10 | 10 |
| cold | warm status filter over 5,005 | 26 | 39 | 39 | 42 |
| refresh | stale snapshot served | 496 | 481 | 502 | 490 |
| refresh | search while the replacement builds | 55 | 108 | 98 | 117 |

The `shared` scenario records what each page did with the same index rather than
a timing. Nodes issued one directory search and named the building index over
the rows already mounted; Messages marked the result region busy with
`Searching the account…` and never rendered its empty-result copy; License Pass
filtered its complete snapshot with zero directory-search requests at all four
widths. That is the observation behind the reuse claims below, which were
previously inferred from the shared hook.

Every milestone is a browser measurement on the fixture payload, not a live
provider timing. The table is the run published in
`docs/performance/license-inventory-browser/report.json`, with its screenshots
beside it - four each for `cold` and `refresh`, and twelve for the three pages
in `shared`; a local run writes the same files to the ignored
`artifacts/license-inventory-browser/` instead.

## Reuse on the other workspaces

The same index answers the other pages that search the account's licenses, so
the fix is not specific to the Licenses table. The `shared` scenario of the
browser check drives each of these against the fixture account and asserts the
behaviour named beside it:

  * `src/components/nodes-workspace.tsx` searches through
    `useLicenseDirectorySearch`, and an incomplete index is labelled
    `Indexing 500 of 5,005 licenses… current rows remain visible` rather than
    being presented as an empty fleet (observed at all four widths);
  * `src/components/dispenser-workspace.tsx` (License Pass) and
    `src/components/messages-workspace.tsx` use the same hook. License Pass
    filters a complete snapshot with no directory-search request, and Messages
    keeps its result region busy instead of showing its empty-result copy;
  * `server/live-data.mjs` serves `/api/licenses/search` from the stored
    complete index through `searchIfReady` and only falls back to a direct
    provider lookup when no ready index exists, which is what keeps those
    searches off the provider walk.

Pages whose reads are bounded provider pages rather than an account-wide walk
(messaging threads, rewards, settings) were left alone: they do not share this
bottleneck.

## Verification boundaries

The coordinated implementation passed `npm run verify` (1,036 server/client tests and
112 script tests), typecheck, lint, and `git diff --check`. Focused tests cover
compact progress, session ownership revalidation, malformed progress, persisted
delta retries, resets during writes, and the existing fresh-isolate resume path.
The browser check reports 72 of 72 checks across the four widths.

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

## Production state

Read on 2026-09-22 after the architecture landed, and re-read after the
verification commit deployed:

  * the production deployment carries the head of `main`. When the architecture
    and its verification commit landed that was
    `8202b6d515b648d8c94b264160bcb83b0db1cbfa` (deployment
    `6f9f1e4e-146c-4fae-99e8-de616435b0b2`), so the deployed revision is the
    reviewed one. Documentation-only commits after it do not change the served
    code, and `npx wrangler deployments status --name nodehub --env production`
    re-confirms which revision is live;
  * `wrangler d1 migrations list nodehub-production --remote` reports no
    migrations to apply, including `0011_license_index_coordination.sql`;
  * `license_index_state` holds the operator's account as
    `complete = 1, indexed_count = 5005, provider_total = 5005`, so a whole
    account-wide index is durable in production rather than rebuilt per read.
  * `license_index_records` for that account still holds 26 chunks with
    contiguous indexes 0..25 and 5,005 records, which is the stored row set the
    search serves rather than a claim about it. The deploy did not rebuild or
    clear it.

Those three are revision, schema, and stored-row evidence. They are not an
authenticated timing of the live account.

### Authenticated read on staging

The staging origin can be measured end to end today, because the acceptance lane
provisions a real wallet-signed tenant there. Read on 2026-09-22 with
`node scripts/license-index-live-check.mjs https://staging.unetworknodes.io`
(wired as `npm run test:live:index`); the durable column was re-read after the
verification commit deployed, and the forced-refresh column is the earlier run
on the architecture commit:

| Read | First, durable index already complete | Forced `refresh=1` |
| --- | ---: | ---: |
| `GET /api/licenses/inventory` | 848 ms (0 rows, complete) | 798 ms, `state=partial` with the previous snapshot plus `indexing` |
| `GET /api/licenses/inventory` again | 219 ms | 191 ms, promoted replacement |
| `GET /api/licenses/search` | 44 ms | 46 ms |
| `GET /api/licenses/groups` | 29 ms | 29 ms |

Two things that matter are visible in that table rather than inferred. A forced
refresh answers 798 ms with the snapshot that already existed and a progress
marker beside it, instead of holding the operator for the whole rebuild; and the
repeat read afterwards is 191 ms against the promoted replacement. This is a
deployed Worker, real D1, and a real session, but the tenant owns no licenses, so
it proves the machinery and not the 5,005-license scale.

The deploy gate now covers these routes as well: `scripts/cloudflare-acceptance.mjs`
adds `/api/licenses/inventory`, `/api/licenses/index` and
`/api/licenses/search?q=zzz` to its signed-in reads, so a staging acceptance run
fails if the build or serve path regresses. That run reports 33 of 33 checks.

### Authenticated read on production

The production origin was measured the same way on the verification revision,
with a real wallet-signed session rather than the demo fixture. It signs in a
throwaway identity that owns no licenses, so it proves the deployed production
Worker serves authenticated index reads, not the 5,005-license scale:

| Read | Production |
| --- | ---: |
| `GET /api/licenses/inventory` | 692 ms (0 rows, complete) |
| `GET /api/licenses/inventory` again | 189 ms |
| `GET /api/licenses/search` | 47 ms |
| `GET /api/licenses/groups` | 20 ms |

That run adds one throwaway account and session to production D1, the same way
the staging lane does; `accounts` went to 35 and `sessions` to 4. The operator's
own `license_index_state` row was re-read afterwards and still holds
`complete = 1, indexed_count = 5005, provider_total = 5005`, so the measurement
did not disturb the account the index exists for.

Two rows in `license_index_state` describe the operator's account. The base slot
is the complete 5,005-row snapshot; the `:refresh` slot holds `indexed_count =
2500, complete = 0`, which is the durable progress of a forced rebuild that was
started during the architecture work and stopped on its segment budget. Because
`updated_at` is later than `indexed_at`, the next authenticated read of that
account is owed a refresh: it will answer from the complete 5,005 rows and resume
the replacement behind the response. That is the designed behaviour for an
interrupted rebuild, and it is self-healing once one segment finishes, but it
does mean the operator's next visit pays one account-wide provider walk in the
background. No build lease is held (`license_index_build_leases` is empty), so
nothing blocks that resume.

What the deployed Worker can be timed on without the operator's session is the
public demo fixture: `GET /api/demo/session` sets the demo cookie, and three
consecutive reads of `/api/licenses/inventory` then answered `200` with the
1,000-license fixture in 1.22 s, 0.96 s and 0.89 s (441 KB each) on the
verification commit. That measures the deployed revision's HTTP and JSON path,
not the durable index: the demo serves a fixture directory, and its account is
1,000 licenses rather than the operator's 5,005.

Live cold and warm timings for the real 5,005-license account therefore remain
unobserved. The wallet-signed acceptance harness signs in with a throwaway key
that owns no licenses, and the operator's own session is not available to this
environment, so the controlled benchmark and the browser numbers above must not
be read as substitutes for them. The measurement itself is one command once that
session exists: point `LIVE_CHECK_STATE_FILE` at a saved cookie jar for the
account, or sign in a wallet that owns it, and run

    LIVE_CHECK_ALLOW_PRODUCTION=1 LIVE_CHECK_REFRESH=1 \
      node scripts/license-index-live-check.mjs https://manage.unetworknodes.io

which records the forced cold read, the promoted replacement, the warm repeat,
and a warm search against the live account. `LIVE_CHECK_REFRESH=1` is an
account-wide provider walk, so it stays an explicit opt-in and the script refuses
the production origin without `LIVE_CHECK_ALLOW_PRODUCTION=1`.
