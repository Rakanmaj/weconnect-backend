BEGIN;

CREATE TABLE IF NOT EXISTS project_code_reviews (
  match_id UUID PRIMARY KEY REFERENCES project_matches(id) ON DELETE CASCADE,
  requested_by UUID NOT NULL REFERENCES users(id),
  begins_at TIMESTAMPTZ NOT NULL,
  meeting_url TEXT NOT NULL CHECK (length(meeting_url) BETWEEN 1 AND 2048),
  submission_ids UUID[] NOT NULL CHECK (cardinality(submission_ids) BETWEEN 1 AND 20),
  status TEXT NOT NULL CHECK (status IN ('requested', 'confirmed', 'reschedule-requested', 'completed', 'superseded')),
  revision INTEGER NOT NULL CHECK (revision > 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO schema_migrations(name) VALUES ('019_project_code_reviews') ON CONFLICT DO NOTHING;
COMMIT;
