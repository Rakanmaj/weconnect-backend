BEGIN;

ALTER TABLE hiring_offers
  ADD COLUMN IF NOT EXISTS replaces_project_purchase BOOLEAN NOT NULL DEFAULT FALSE;

INSERT INTO schema_migrations(name) VALUES ('020_paid_project_hire_offers') ON CONFLICT DO NOTHING;
COMMIT;
