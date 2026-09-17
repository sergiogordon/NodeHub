-- NodeHub Cloudflare D1 schema, migration 2: fleet-scan jobs.
--
-- `server/fleet-scan-service.mjs` already records a `/api/statistics/fleet-performance`
-- scan as a bounded, account-scoped job, but its store is per-isolate and in
-- memory, so a job started in one isolate is invisible to a consumer in another.
-- This table is that store's durable half. The application surface does not
-- change: the same job id, the same account scope, the same four statuses, the
-- same 15-minute terminal retention and the same `FLEET_SCAN_CAPACITY` refusal.
--
-- What is stored is deliberately only the six-field summary the service keeps:
-- the job id, the account it is scoped to, the executor name, the start and
-- update timestamps, and the bounded outcome. Never the scan payload, never the
-- license rows, never a license identifier, and never an upstream error message,
-- because `errorCode()` in the service reduces a failure to its reviewed code
-- and the payload belongs to the caller that asked for the scan.
--
-- The terminal/live constraint below is what makes that a schema fact rather
-- than a convention: a `pending`/`running` row cannot carry an outcome, and a
-- `succeeded`/`failed` row cannot omit one. A live job is exactly the record the
-- service holds between `start()` and `settle()`.
--
-- Apply with `npx wrangler d1 migrations apply <database> --local|--remote`.

-- ---------------------------------------------------------------------------
-- Fleet-scan jobs
-- ---------------------------------------------------------------------------

-- `account_id` is the application's session key (`<subjectId>:<wallet>`), not
-- the `acct_` tenant id, because that is what the route scopes a scan to. Like
-- `sessions.account_id` and `earning_history.account_id` it is deliberately not
-- a foreign key yet: the fleet scan is scoped to the authenticated session, and
-- a hard reference would reject a valid job whose tenant row has not been
-- written yet.
CREATE TABLE IF NOT EXISTS fleet_scan_jobs (
  job_id      TEXT PRIMARY KEY,
  account_id  TEXT NOT NULL,
  executor    TEXT NOT NULL,
  status      TEXT NOT NULL,
  started_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  finished_at TEXT,
  outcome     TEXT,
  -- `job-` style ids and `randomUUID()` both fit; so does any id the service's
  -- own `JOB_ID` pattern accepts.
  CONSTRAINT fleet_scan_jobs_job_id_shape CHECK (length(job_id) BETWEEN 8 AND 64),
  -- The session key is printable and at most 320 characters, matching the
  -- service's `ACCOUNT_ID` pattern. The pattern's other rule, that the value
  -- contains no control character, is enforced by the adapter: this schema
  -- leaves the subject-shaped columns unconstrained the same way
  -- `sessions.unetwork_subject` is.
  CONSTRAINT fleet_scan_jobs_account_shape CHECK (length(account_id) BETWEEN 1 AND 320),
  -- The executor's own name, or `custom`. Bounded so an anonymous or exotic
  -- function name cannot become an unbounded column.
  CONSTRAINT fleet_scan_jobs_executor_shape CHECK (length(executor) BETWEEN 1 AND 64),
  CONSTRAINT fleet_scan_jobs_status_domain CHECK (status IN ('pending', 'running', 'succeeded', 'failed')),
  -- Every timestamp is the fixed-width UTC form `toISOString()` produces, which
  -- is why the retention comparison below can be a plain text `<=`: in this
  -- exact form, lexicographic order and chronological order are the same order.
  CONSTRAINT fleet_scan_jobs_started_shape  CHECK (started_at  LIKE '____-__-__T__:__:__.___Z'),
  CONSTRAINT fleet_scan_jobs_updated_shape  CHECK (updated_at  LIKE '____-__-__T__:__:__.___Z'),
  CONSTRAINT fleet_scan_jobs_finished_shape CHECK (finished_at IS NULL OR finished_at LIKE '____-__-__T__:__:__.___Z'),
  -- The bounded outcome, and only when the job is terminal. Bounded again here
  -- because the column is the one place a payload could hide; the braces check
  -- keeps a bare scalar or an array out without depending on the JSON
  -- extension.
  CONSTRAINT fleet_scan_jobs_outcome_shape CHECK (
    outcome IS NULL
    OR (length(outcome) <= 1024 AND substr(outcome, 1, 1) = '{' AND substr(outcome, -1) = '}')
  ),
  CONSTRAINT fleet_scan_jobs_outcome_domain CHECK (
    (status IN ('pending', 'running') AND outcome IS NULL AND finished_at IS NULL)
    OR (status IN ('succeeded', 'failed') AND outcome IS NOT NULL AND finished_at IS NOT NULL)
  )
) STRICT;

-- `STRICT` is the one place this migration is deliberately stricter than
-- `0001_init.sql`, whose tables are not declared strict. Every column here is
-- already guarded to the shape the adapter writes, so strict typing costs
-- nothing and makes "this column holds a string" a fact of the table rather than
-- a convention: a number or a blob bound into `finished_at` is refused by the
-- engine, which is what the retention comparison's text ordering depends on.
-- Later migrations can adopt the same declaration per table; changing an applied
-- table's strictness needs a rebuild, so it is deliberately not done here.

-- The retention sweep: every new job first deletes the terminal jobs whose
-- 15-minute window has closed, and that predicate is on `finished_at` (the
-- moment the window starts), not on `started_at`. An index on `(status,
-- finished_at)` is therefore the one that serves it; `(status, started_at)`
-- would be scanned instead.
CREATE INDEX IF NOT EXISTS fleet_scan_jobs_retention ON fleet_scan_jobs (status, finished_at);

-- Every read is account-scoped, and the cap is counted over the same retained
-- set, so this index leads with `account_id` and carries `started_at` for the
-- oldest-first ordering a status or history read wants.
CREATE INDEX IF NOT EXISTS fleet_scan_jobs_account ON fleet_scan_jobs (account_id, started_at);
