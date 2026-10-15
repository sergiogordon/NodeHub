-- Manual Grok compose queue metadata and send idempotency binding.

ALTER TABLE ulo_reply_queue ADD COLUMN queue_origin TEXT;
ALTER TABLE ulo_reply_queue ADD COLUMN send_idempotency_key TEXT;
