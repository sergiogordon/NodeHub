-- Separately approved release step. Does not enable inference or provision services.
CREATE TABLE luna_guide_jobs (
 tenant_id TEXT NOT NULL REFERENCES accounts(id), id TEXT NOT NULL,
 revision TEXT NOT NULL, payload TEXT NOT NULL, file_bytes INTEGER NOT NULL,
 page_count INTEGER NOT NULL DEFAULT 0, expires_at TEXT NOT NULL,
 purged INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
 PRIMARY KEY (tenant_id,id)
);
CREATE INDEX luna_guide_expiry ON luna_guide_jobs(expires_at,purged);
CREATE TABLE luna_guide_files (
 tenant_id TEXT NOT NULL, job_id TEXT NOT NULL, chunk_index INTEGER NOT NULL,
 payload TEXT NOT NULL, PRIMARY KEY(tenant_id,job_id,chunk_index),
 FOREIGN KEY(tenant_id,job_id) REFERENCES luna_guide_jobs(tenant_id,id)
);
CREATE TABLE luna_guide_pages (
 tenant_id TEXT NOT NULL, revision TEXT NOT NULL, job_id TEXT NOT NULL,
 page_number INTEGER NOT NULL, payload TEXT NOT NULL, source_bytes INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,revision),
 FOREIGN KEY(tenant_id,job_id) REFERENCES luna_guide_jobs(tenant_id,id)
);
CREATE INDEX luna_guide_page_job ON luna_guide_pages(tenant_id,job_id,page_number);
CREATE TABLE luna_guide_sections (
 tenant_id TEXT NOT NULL, page_revision TEXT NOT NULL, ordinal INTEGER NOT NULL,
 payload TEXT NOT NULL, source_bytes INTEGER NOT NULL, PRIMARY KEY(tenant_id,page_revision,ordinal),
 FOREIGN KEY(tenant_id,page_revision) REFERENCES luna_guide_pages(tenant_id,revision)
);
CREATE TABLE luna_guide_budget (
 tenant_id TEXT PRIMARY KEY REFERENCES accounts(id),
 reserved_cents INTEGER NOT NULL DEFAULT 0 CHECK(reserved_cents BETWEEN 0 AND 400)
);
