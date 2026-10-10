-- Persist the bounded unread discovery cursor for explicit interactive resumption.
-- No message bodies, consent changes, scheduling or budget changes.
ALTER TABLE message_scan_runs ADD COLUMN next_cursor TEXT
  CHECK (next_cursor IS NULL OR length(next_cursor) BETWEEN 1 AND 128);
