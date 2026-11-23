# License Pass security and schema review

Live public issuance remains disabled: the source approval constant is false,
provider command boundaries remain unapproved, and no deployment switch or pilot
account was configured. All issuance and browser tests use fake providers or
synthetic licenses. There is no push, PR, deployment or remote SQL in this branch.
The independently approved migration 0015 was handled by its separate task.

## Compact security review

| Boundary | Implemented behavior and practical limit |
| --- | --- |
| Account/pass identity | Authenticated owner routes derive the tenant from the session, reject caller tenant selectors and check widget ownership. Tokens are hashed, unique and bound to the selected pass. The presented hash is retained across owner-session lookup and checked before activation and at every provider command; early/later rotations reject it. Rotation preserves pause. |
| Overlapping pools | Existing account/license uniqueness makes a license exclusive to one pass. A second pass gets explicit POOL_CONFLICT. Only unallocated available membership can be released and reassigned; reserved, issued and ambiguous licenses stay locked. |
| Durable admission | D1 atomic batches match the pass identity, verified policy revision, token, pause/expiry and remaining lifetime budget. Origin is checked against that revision before admission. Unique request keys replay the same reservation; locks prevent concurrent allocation across isolates. Every admitted attempt consumes budget, including failures and uncertainty; no retry/refund creates headroom. Production refuses ephemeral stores. Both public admission routes apply kill switches and rate limiting before spending budget. |
| Duplicate-session cleanup | One atomic compare-and-set releases only an unstarted reservation and settles its pool, allocation and job together. An activation that started/settled first defeats cleanup. Real SQLite tests cover both orders, a blocked provider create with late duplicate session failure, post-issuance failure and injected transaction rollback. |
| Fresh ownership | Final owned-license reads retain flags, in-transit, wallet ownership, leased and bound facts. Restrictive new values override stale false values; missing flag/transit facts fail closed. Policy and all issuance gates are rechecked at each provider command boundary. Provider state can still change after its final read because no upstream atomic ownership/issuance primitive is verified. |
| Domains | Exact HTTPS Origin allowlists and a checked parent/frame relay restrict browser use. Origin is forgeable by non-browser clients and public tokens are visible to visitors; neither is visitor authentication or complete abuse protection. Pilot restriction, durable cap and existing rate limits remain additional controls. |
| Terms and expiry | Provider/storage sharePercentage remains UNO; the ULO input explicitly converts its complement. Both labeled percentages total 100; the existing marketplace threshold is UNO at least 50. Fixed provider-evidence fixtures and browser payload checks cover UNO 55 and 75. Reservation snapshots preserve pending/issued terms across edits. Local pass pause/expiry stops new requests; no provider code expiry or revocation is invented. An in-flight provider action can complete. |
| Uncertainty | Durable compare-and-set selects one activation winner. Unknown, interrupted or timed-out provider outcomes are quarantined and never automatically reissued. Read-only reconciliation checks the exact license and snapshotted terms before settling encrypted code history. |
| Windows port | Authorized commit 4e9f61e202fb98e59e646012dd851863a7c78a21 contributes only path, ACL, subprocess and test portability changes. Owner-only ACL enforcement fails closed; staging files are exclusive and private before bytes are written. Encryption/AAD/key checks and POSIX 0600/0700 checks remain. No skip/assertion weakening or real OCR invocation. |

The existing owner-session refresh/lifetime limitation remains an activation
blocker. No persistent grant or new secret was introduced. Selecting the pilot,
customer pools, reviewed terms and activation requires later explicit approval.

## 0016 risks, compatibility and rollback

The exact SQL is linked at [0016](../../migrations/0016_license_pass_definitions.sql)
and reproduced below. Checked-out file SHA-256: `51873b7d8c98d2631f063d82ec73e7fa18f6a4a3499e0c9c1fd3dc59bb3fdb08`.
Canonical Git blob SHA-256: `fbbed7ac8e824d022ce013e2a22b37dc9b117e1d36e9c50e4a8795a08fbc4e5e`; the difference is line endings.
**This is local-only review material, not approval to execute remotely.**

0016 adds per-pass definitions, pool membership, reservation term snapshots and
indexes. It preserves legacy IDs/hashes/settings, encrypted allocation/code
history and the original config table. Legacy imports are paused with zero
budget and empty origins. Existing single-pass reads remain compatible; migrated
writes require expectedRevision and may return 409 until an old client refreshes.
The old config projection is frozen after v2 edits. Historical issued allocation
terms remain authoritative; snapshot backfill does not rewrite them.

Review backup/integrity, valid legacy terms, token uniqueness, pool/config matches,
unfinished reservations and before/after row counts before a separately approved
remote run. Invalid legacy terms fail rather than silently clamp. Index creation,
table scans/backfills and ALTER operations can contend with traffic or fail on
invalid/duplicate data; use a reviewed maintenance procedure. This tracked
one-time migration is not safe to rerun blindly. The new D1 code requires 0016;
missing schema fails closed. Do not deploy that code before schema review.

Rollback means rolling back the application with every issuance gate off while
retaining the additive schema and claim history. New passes remain invisible to
the old app. Its old pool view cannot distinguish pass membership, so never
enable old issuance after rollback. No destructive down migration, history
deletion, storage-key rotation or ambiguous-license reassignment is provided.

```sql
-- LOCAL REVIEW ONLY: requires separate remote approval; do not apply remotely.
-- Additive multi-pass schema. Keeps original configs, pools, allocations and encrypted codes.
CREATE TABLE IF NOT EXISTS license_pass_definitions (
  tenant_id       TEXT NOT NULL,
  widget_id       TEXT NOT NULL,
  name            TEXT NOT NULL,
  terms           TEXT NOT NULL,
  state           TEXT NOT NULL,
  -- NULL until a token is rotated in. A config without a hash is not claimable.
  token_hash      TEXT,
  token_issued_at TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  policy_version INTEGER NOT NULL DEFAULT 2 CHECK (policy_version = 2),
  hard_limit INTEGER NOT NULL DEFAULT 0 CHECK (hard_limit BETWEEN 0 AND 10000),
  allowed_origins TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(allowed_origins) AND json_type(allowed_origins) = 'array'),
  pass_expires_at TEXT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  legacy INTEGER NOT NULL DEFAULT 0 CHECK (legacy IN (0,1)),
  share_percentage INTEGER NOT NULL DEFAULT 50 CHECK (share_percentage BETWEEN 0 AND 100),
  duration_months INTEGER NOT NULL DEFAULT 2 CHECK (duration_months BETWEEN 1 AND 12),
  min_uptime_percentage INTEGER NOT NULL DEFAULT 30 CHECK (min_uptime_percentage BETWEEN 0 AND 100),
  marketplace_on INTEGER NOT NULL DEFAULT 0 CHECK (marketplace_on IN (0,1) AND (marketplace_on = 0 OR share_percentage >= 50)),
  PRIMARY KEY (tenant_id, widget_id),
  CONSTRAINT license_pass_definitions_widget_shape CHECK (length(widget_id) BETWEEN 8 AND 64),
  CONSTRAINT license_pass_definitions_name_shape CHECK (length(name) BETWEEN 1 AND 80),
  CONSTRAINT license_pass_definitions_terms_shape CHECK (length(terms) <= 2000),
  CONSTRAINT license_pass_definitions_state_domain CHECK (state IN ('open', 'closed')),
  -- A token hash is SHA-256 hex or it is absent. `NOT GLOB '*[^0-9a-f]*'` is
  -- the only way to say "hex only" in SQLite, and it runs after the length
  -- check so a short value is rejected by the cheaper test first.
  CONSTRAINT license_pass_definitions_token_shape CHECK (
    token_hash IS NULL
    OR (length(token_hash) = 64 AND token_hash NOT GLOB '*[^0-9a-f]*')
  ),
  CONSTRAINT license_pass_definitions_issued_shape CHECK (
    token_issued_at IS NULL OR token_issued_at LIKE '____-__-__T__:__:__.___Z'
  ),
  CONSTRAINT license_pass_definitions_created_shape CHECK (created_at LIKE '____-__-__T__:__:__.___Z'),
  CONSTRAINT license_pass_definitions_updated_shape CHECK (updated_at LIKE '____-__-__T__:__:__.___Z'),
  -- A rotated token always has an issue time, and a config with no token never
  -- has one, so the pair cannot drift out of step.
  CONSTRAINT license_pass_definitions_token_pair CHECK ((token_hash IS NULL) = (token_issued_at IS NULL))
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS license_pass_definitions_widget ON license_pass_definitions (widget_id);

CREATE UNIQUE INDEX license_pass_definitions_token ON license_pass_definitions(token_hash) WHERE token_hash IS NOT NULL;
-- Retain the old config table for rollback. Import without opening issuance.
INSERT INTO license_pass_definitions
(tenant_id,widget_id,name,terms,state,token_hash,token_issued_at,created_at,updated_at,share_percentage,duration_months,min_uptime_percentage,marketplace_on,legacy)
SELECT tenant_id,widget_id,name,terms,'closed',token_hash,token_issued_at,created_at,updated_at,share_percentage,duration_months,min_uptime_percentage,marketplace_on,1 FROM license_pass_configs;
ALTER TABLE license_pass_pool ADD COLUMN widget_id TEXT;
UPDATE license_pass_pool SET widget_id = (SELECT widget_id FROM license_pass_configs c WHERE c.tenant_id = license_pass_pool.tenant_id);
CREATE INDEX license_pass_pool_by_pass ON license_pass_pool(tenant_id,widget_id,state,added_at,entry_id);
ALTER TABLE license_pass_reservations ADD COLUMN terms_json TEXT CHECK (terms_json IS NULL OR json_valid(terms_json));
-- Snapshot existing terms for unfinished claims; issued allocation terms remain authoritative.
UPDATE license_pass_reservations SET terms_json = (
 SELECT json_object('sharePercentage',c.share_percentage,'durationMonths',c.duration_months,'minUptimePercentage',c.min_uptime_percentage,'marketplaceOn',json(CASE WHEN c.marketplace_on THEN 'true' ELSE 'false' END))
 FROM license_pass_configs c WHERE c.widget_id = license_pass_reservations.widget_id
);
CREATE INDEX license_pass_reservations_budget ON license_pass_reservations(tenant_id,widget_id);
```
