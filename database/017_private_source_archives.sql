BEGIN;
ALTER TABLE project_evidence_files DROP CONSTRAINT IF EXISTS project_evidence_files_mime_type_check;
ALTER TABLE project_evidence_files ADD CONSTRAINT project_evidence_files_mime_type_check
  CHECK (mime_type IN ('application/pdf','image/png','image/jpeg','application/zip'));
INSERT INTO schema_migrations(name) VALUES ('017_private_source_archives') ON CONFLICT DO NOTHING;
COMMIT;
