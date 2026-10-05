-- Apply only after release review. No inference provider is enabled by this migration.
CREATE TABLE luna_knowledge (
 tenant_id TEXT PRIMARY KEY REFERENCES accounts(id),
 revision TEXT NOT NULL,
 payload TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 purge_due_at TEXT
);
CREATE INDEX luna_knowledge_purge_due ON luna_knowledge(purge_due_at);

