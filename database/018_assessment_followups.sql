-- Server-only adaptive questions, their scoring criteria and the original grade.
BEGIN;
ALTER TABLE growth_attempts ADD COLUMN IF NOT EXISTS assessment_followup JSONB;
INSERT INTO schema_migrations(name) VALUES('018_assessment_followups') ON CONFLICT DO NOTHING;
COMMIT;
