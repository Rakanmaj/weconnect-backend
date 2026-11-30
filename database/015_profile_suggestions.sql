BEGIN;

CREATE TABLE IF NOT EXISTS profile_suggestions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  developer_id UUID NOT NULL REFERENCES developer_profiles(user_id) ON DELETE CASCADE,
  field VARCHAR(40) NOT NULL CHECK (field IN ('bio', 'skills', 'career_goals', 'preferred_position')),
  suggested_value TEXT NOT NULL,
  original_value TEXT NOT NULL DEFAULT '',
  evidence_keys TEXT[] NOT NULL DEFAULT '{}',
  status VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected')),
  source VARCHAR(24) NOT NULL DEFAULT 'evidence' CHECK (source IN ('evidence', 'ai')),
  error_message TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS profile_suggestions_pending_idx
  ON profile_suggestions(developer_id, status) WHERE status = 'pending';

INSERT INTO schema_migrations(name) VALUES('015_profile_suggestions') ON CONFLICT DO NOTHING;
COMMIT;