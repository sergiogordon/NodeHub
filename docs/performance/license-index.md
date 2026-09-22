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

## Controlled benchmark

Run `node scripts/license-index-benchmark.mjs --progress` on Node with
`node:sqlite`. Without `--progress`, the harness uses the original full-snapshot
polling protocol. To reproduce the original baseline exactly, run the harness
against commit `700039f3722aa3ac26c6d9d9ca64433c59e73a4d` with the original
directory and D1 adapter.

Both measurements use 5,005 synthetic licenses, a 100-row provider page cap,
80 ms latency per provider read, 10 ms per SQLite batch, and three cold runs.
The original client polling delay is 1,500 ms; compact progress supplies its own
500 ms interval. Provider concurrency and page size are unchanged.

| Metric | Original | Compact progress + changed chunks |
| --- | ---: | ---: |
| Complete index observed | 4.83–4.87 s | 1.85–1.91 s |
| Initial catalog | 0.20–0.21 s | 0.20–0.21 s |
| Warm exact alias query | <1 ms | <1 ms |
| Provider reads | 55 | 55 |
| Serialized response bytes | 2,419,779 | 1,336,960 |
| Bound database-write bytes | 3,262,199 | 2,073,634 |
| Database statements | 129 | 77 |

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

The first implementation passes `npm run verify` (1,018 server/client tests and
112 script tests), typecheck, lint, and `git diff --check`. Focused tests cover
compact progress, session ownership revalidation, malformed progress, persisted
delta retries, resets during writes, and the existing fresh-isolate resume path.

Cross-isolate writer deduplication is still required: the existing in-memory
refresh registry coordinates only one Worker isolate. Live provider timings,
production deployment, and the complete architectural goal are not established
by this benchmark.
