-- Record the affirmative action without inventing it for historical choices.
ALTER TABLE account_acceptance ADD COLUMN action TEXT CHECK(action IN ('accept_terms','accept_google','decline_google','revoke_google'));
ALTER TABLE account_acceptance_events ADD COLUMN action TEXT CHECK(action IN ('accept_terms','accept_google','decline_google','revoke_google'));
