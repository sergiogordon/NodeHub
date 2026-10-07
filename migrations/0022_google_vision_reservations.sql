-- Reviewed release only; does not provision Google access or enable spending.
CREATE TABLE luna_ocr_reservations (
 project_id TEXT NOT NULL, tenant_id TEXT NOT NULL REFERENCES accounts(id),
 attempt_id TEXT NOT NULL, input_digest TEXT NOT NULL, units INTEGER NOT NULL CHECK(units BETWEEN 1 AND 5),
 reserved_micros INTEGER NOT NULL CHECK(reserved_micros > 0),
 phase TEXT NOT NULL CHECK(phase IN ('reserved','dispatched','completed')),
 completed_units INTEGER, created_at TEXT NOT NULL,
 PRIMARY KEY(project_id,tenant_id,attempt_id)
);
CREATE INDEX luna_ocr_project_usage ON luna_ocr_reservations(project_id,reserved_micros,units);
CREATE INDEX luna_ocr_tenant_usage ON luna_ocr_reservations(project_id,tenant_id,reserved_micros,units);
