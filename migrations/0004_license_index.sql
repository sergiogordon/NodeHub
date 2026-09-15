-- NodeHub Cloudflare D1 schema, migration 4: the durable, resumable
-- account-wide license index.
--
-- `server/license-directory.mjs` builds the searchable account index from the
-- provider's paged `licenses.list` read. That build needs one page read per
-- page, and the production measurement is that the operator's 5,005-license
-- account costs 51 of them at the provider's 100-row cap, which does not fit in
-- one Workers Free invocation (hard 50 subrequests, and `limits.subrequests`
-- cannot be raised on that plan). Before this migration the build could only
-- fail closed with `LICENSE_DIRECTORY_SUBREQUEST_BUDGET`, which it still does
-- when no durable store is configured.
--
-- These two tables are the durable half of that build. They store progress, so
-- the index is assembled across as many invocations as it needs and then served
-- from the rows here without any upstream inventory read at all while it is
-- fresh:
--
--   * `license_index_state` is one row per account: how far the build got, the
--     provider's own total, and whether the last build finished.
--   * `license_index_records` holds the projected license records, in order, in
--     bounded chunks. The index is rebuilt in memory from these rows, so what is
--     stored is exactly what the search serves: no raw provider page, no
--     credential, and no identifier the directory had not already projected.
--
-- What is deliberately NOT stored is the provider response. The records here are
-- the projected shape `projectLicense` returns (id, alias, lease/bound flags,
-- node and device names, timestamps), which is the same material the in-memory
-- index already holds for the session that asked. No access token, no wallet
-- address, no signature, and no upstream error text is a column anywhere in
-- these tables.
--
-- Apply with `npx wrangler d1 migrations apply <database> --local|--remote`.

-- ---------------------------------------------------------------------------
-- Account key
-- ---------------------------------------------------------------------------

-- `account_id` is the directory's own session key, `<subjectId>:<lowercased
-- wallet>`, and NOT the `acct_` tenant id, so it deliberately carries no
-- `REFERENCES accounts (id)`. This is the same decision, for the same reason, as
-- `fleet_scan_jobs.account_id` in `0002_fleet_scan_jobs.sql`: the route scopes
-- the index to the authenticated session, the two values are different kinds of
-- identifier, and a hard reference to a value that can never match would reject
-- every write. Tenant isolation is not weaker for it: the primary key IS the
-- scope, the adapter only ever reads or writes the row for the key it was
-- handed, and the directory re-derives that key from the authenticated session
-- on every request.

-- ---------------------------------------------------------------------------
-- Build progress
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS license_index_state (
  account_id     TEXT PRIMARY KEY,
  -- The offset the next page read starts at. The adapter resumes from the number
  -- of records it can actually read back rather than from this column, so a
  -- state row that landed without its chunk cannot make a resumed build skip a
  -- page.
  next_offset    INTEGER NOT NULL,
  -- The provider's measured page size, which the first invocation probes for and
  -- later invocations reuse. NULL only before that measurement exists.
  page_size      INTEGER,
  -- The provider's own count for the account. NULL when the provider reports no
  -- total, in which case the build terminates on a short page exactly as the
  -- in-process build does.
  provider_total INTEGER,
  -- How many projected records the chunks below hold. Kept equal to
  -- `next_offset` by the adapter, and checked against the rows it reads back.
  indexed_count  INTEGER NOT NULL DEFAULT 0,
  -- 1 only when the build ran to its own end. A complete row is never written
  -- for a partially indexed account.
  complete       INTEGER NOT NULL DEFAULT 0,
  started_at     TEXT,
  indexed_at     TEXT,
  updated_at     TEXT NOT NULL,
  CONSTRAINT license_index_state_account_shape CHECK (length(account_id) BETWEEN 1 AND 320),
  CONSTRAINT license_index_state_offset_domain CHECK (next_offset >= 0 AND next_offset <= 250000),
  CONSTRAINT license_index_state_page_size_domain CHECK (page_size IS NULL OR (page_size >= 1 AND page_size <= 1000)),
  CONSTRAINT license_index_state_provider_total_domain CHECK (provider_total IS NULL OR (provider_total >= 0 AND provider_total <= 250000)),
  CONSTRAINT license_index_state_indexed_count_domain CHECK (indexed_count >= 0 AND indexed_count <= 250000),
  CONSTRAINT license_index_state_complete_domain CHECK (complete IN (0, 1)),
  -- Every timestamp is the fixed-width UTC form `toISOString()` produces, which
  -- is why the retention sweep can compare them as text.
  CONSTRAINT license_index_state_started_shape CHECK (started_at IS NULL OR started_at LIKE '____-__-__T__:__:__.___Z'),
  CONSTRAINT license_index_state_indexed_shape CHECK (indexed_at IS NULL OR indexed_at LIKE '____-__-__T__:__:__.___Z'),
  CONSTRAINT license_index_state_updated_shape CHECK (updated_at LIKE '____-__-__T__:__:__.___Z'),
  -- The two facts that make "complete" mean something, as a schema property
  -- rather than a convention: a complete row has an indexed timestamp, and when
  -- the provider reported a total the stored record count equals it. A partially
  -- built row can never look complete, and a complete row can never describe a
  -- short index.
  CONSTRAINT license_index_state_complete_coupling CHECK (
    (complete = 0 AND indexed_at IS NULL AND indexed_count = next_offset)
    OR (complete = 1
        AND indexed_at IS NOT NULL
        AND indexed_count = next_offset
        AND (provider_total IS NULL OR indexed_count = provider_total))
  )
) STRICT;

-- ---------------------------------------------------------------------------
-- Indexed records
-- ---------------------------------------------------------------------------

-- The projected records, in build order, chunked so one row stays far inside
-- D1's value limit. A chunk is immutable once written: `chunk_index` is derived
-- from the record's position, so a resumed build only ever appends new chunks
-- and the adapter never rewrites one. That is what makes "the rows this isolate
-- believes D1 holds" a count instead of a comparison.
CREATE TABLE IF NOT EXISTS license_index_records (
  account_id  TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  records     TEXT NOT NULL,
  PRIMARY KEY (account_id, chunk_index),
  CONSTRAINT license_index_records_account_shape CHECK (length(account_id) BETWEEN 1 AND 320),
  -- 400 records per chunk (the adapter's `RECORDS_PER_CHUNK`) over the
  -- directory's own 250,000-record ceiling is 625 chunks, so this bound is that
  -- ceiling expressed in chunk indexes rather than a new one. A write past it
  -- fails the insert instead of quietly growing the table.
  CONSTRAINT license_index_records_chunk_domain CHECK (chunk_index >= 0 AND chunk_index <= 624),
  -- A JSON array of records, and never more than 256 KiB of it. The length check
  -- is the loud ceiling: a projected record that grew enough to threaten D1's
  -- row value limit fails here as a storage error instead of being written as a
  -- row the read path would then have to cope with.
  CONSTRAINT license_index_records_records_shape CHECK (
    length(records) BETWEEN 2 AND 262144
    AND substr(records, 1, 1) = '['
    AND substr(records, -1) = ']'
  )
) STRICT;

-- Reads are always "every chunk of one account, in order"; the primary key
-- already serves that prefix scan, so no second index is added. The retention
-- sweep deletes by `account_id` too, and again leads with the primary key.
