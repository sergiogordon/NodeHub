-- OFF-BY-DEFAULT foundation. No account backfill, paid products or remote apply.
-- Retain admission tombstones even if a provider account is recreated/deleted.
CREATE TABLE nodehub_plan_accounts (
  account_id TEXT PRIMARY KEY,
  owner_subject TEXT NOT NULL UNIQUE,
  owner_wallet TEXT NOT NULL UNIQUE CHECK(owner_wallet = lower(owner_wallet)),
  trial_started_at TEXT NOT NULL,
  trial_ends_at TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0 CHECK(revision >= 0),
  state_json TEXT NOT NULL CHECK(json_valid(state_json)),
  CHECK(json_extract(state_json, '$.version') IS 1),
  CHECK(json_extract(state_json, '$.accountId') IS account_id),
  CHECK(json_extract(state_json, '$.owner.subjectId') IS owner_subject),
  CHECK(json_extract(state_json, '$.owner.walletAddress') IS owner_wallet),
  CHECK(json_extract(state_json, '$.trialStartedAt') IS trial_started_at),
  CHECK(json_extract(state_json, '$.trialEndsAt') IS trial_ends_at)
);
CREATE UNIQUE INDEX nodehub_plan_customer_unique ON nodehub_plan_accounts(json_extract(state_json, '$.subscription.customerId'))
WHERE json_extract(state_json, '$.subscription.customerId') IS NOT NULL;
CREATE UNIQUE INDEX nodehub_plan_subscription_unique ON nodehub_plan_accounts(json_extract(state_json, '$.subscription.subscriptionId'))
WHERE json_extract(state_json, '$.subscription.subscriptionId') IS NOT NULL;
CREATE TRIGGER nodehub_plan_identity_immutable BEFORE UPDATE OF account_id, owner_subject, owner_wallet, trial_started_at, trial_ends_at ON nodehub_plan_accounts
BEGIN SELECT RAISE(ABORT, 'TRIAL_IDENTITY_IMMUTABLE'); END;
CREATE TRIGGER nodehub_plan_ledger_retained BEFORE DELETE ON nodehub_plan_accounts
BEGIN SELECT RAISE(ABORT, 'TRIAL_LEDGER_RETAINED'); END;
