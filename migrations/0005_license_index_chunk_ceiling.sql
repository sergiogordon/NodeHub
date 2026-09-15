-- NodeHub Cloudflare D1 schema, migration 5: the license-index chunk ceiling,
-- restated for the chunk size the row ceiling actually allows.
--
-- `0004_license_index.sql` bounded `license_index_records.chunk_index` at 624,
-- which is the directory's 250,000-record ceiling expressed in 400-record
-- chunks. The same migration caps one serialized chunk at 256 KiB, and 400
-- records do not fit under that cap for real fleet data: `projectLicense` emits
-- the same key set for every record, so a record with every provider string
-- absent already serializes to 589 characters, a record with a real alias, node
-- id, device name and tier is 630, and the same record with generous provider
-- strings (a 100-character alias, 64-character ids, a 200-character flag reason)
-- is 1,039. Those three shapes are 236 KiB, 252 KiB and 416 KiB at 400 records
-- per chunk. The adapter now stores 200 records per chunk
-- (`server/storage/d1-license-index-store.mjs`'s `RECORDS_PER_CHUNK`), where the
-- same shapes are 118 KiB, 126 KiB and 208 KiB, and this migration is the same
-- record ceiling expressed in those chunks: 250,000 / 200 = 1,250 chunks, so
-- indexes 0 through 1,249.
--
-- SQLite cannot change a CHECK constraint in place, so the table is rebuilt. It
-- has no foreign keys, nothing references it, and the copy preserves every row
-- it holds, so a rebuild on a populated table is still a pure schema change.
-- Application is unchanged:
-- `npx wrangler d1 migrations apply <database> --local|--remote`.
--
-- The adapter's own capacity check derives `maxChunks` from `RECORDS_PER_CHUNK`,
-- so the two numbers stay in step; this constraint is the database's own
-- backstop for a write that got past it.

CREATE TABLE IF NOT EXISTS license_index_records_chunk_ceiling (
  account_id  TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  records     TEXT NOT NULL,
  PRIMARY KEY (account_id, chunk_index),
  CONSTRAINT license_index_records_account_shape CHECK (length(account_id) BETWEEN 1 AND 320),
  -- 200 records per chunk (the adapter's `RECORDS_PER_CHUNK`) over the
  -- directory's own 250,000-record ceiling is 1,250 chunks, so this bound is that
  -- ceiling expressed in chunk indexes rather than a new one. A write past it
  -- fails the insert instead of quietly growing the table.
  CONSTRAINT license_index_records_chunk_domain CHECK (chunk_index >= 0 AND chunk_index <= 1249),
  CONSTRAINT license_index_records_records_shape CHECK (
    length(records) BETWEEN 2 AND 262144
    AND substr(records, 1, 1) = '['
    AND substr(records, -1) = ']'
  )
) STRICT;

INSERT INTO license_index_records_chunk_ceiling (account_id, chunk_index, records)
SELECT account_id, chunk_index, records FROM license_index_records;

DROP TABLE license_index_records;

ALTER TABLE license_index_records_chunk_ceiling RENAME TO license_index_records;
