-- Resume an account's bounded unread-conversation walk across Queue deliveries.
-- The cursor is a provider conversation ID, never a credential or message body.
ALTER TABLE automation_work_items ADD COLUMN message_cursor TEXT;
