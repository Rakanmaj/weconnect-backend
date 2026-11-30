-- Developer matching dossiers, CV text cache, and match run audit.
BEGIN;

CREATE TABLE IF NOT EXISTS developer_matching_dossiers (
  developer_id UUID PRIMARY KEY REFERENCES developer_profiles(user_id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  packet JSONB NOT NULL DEFAULT '{}'::jsonb,
  packet_digest TEXT NOT NULL DEFAULT '',
  built_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS developer_matching_dossiers_built_at
  ON developer_matching_dossiers(built_at DESC);

CREATE TABLE IF NOT EXISTS profile_cv_text (
  file_id UUID PRIMARY KEY REFERENCES profile_files(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content_sha256 TEXT NOT NULL,
  extracted_text TEXT NOT NULL DEFAULT '' CHECK (length(extracted_text) <= 100000),
  extraction_status TEXT NOT NULL DEFAULT 'empty'
    CHECK (extraction_status IN ('ok', 'empty', 'failed', 'unsupported')),
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS profile_cv_text_user_idx ON profile_cv_text(user_id, extracted_at DESC);

CREATE TABLE IF NOT EXISTS project_match_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES company_projects(id) ON DELETE CASCADE,
  strategy_requested TEXT NOT NULL DEFAULT 'algorithm'
    CHECK (strategy_requested IN ('algorithm', 'hybrid', 'ai')),
  strategy_applied TEXT NOT NULL DEFAULT 'algorithm'
    CHECK (strategy_applied IN ('algorithm', 'hybrid', 'ai')),
  provider TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  pool_eligible INTEGER NOT NULL DEFAULT 0 CHECK (pool_eligible >= 0),
  pool_shortlisted INTEGER NOT NULL DEFAULT 0 CHECK (pool_shortlisted >= 0),
  fallback_reason TEXT NOT NULL DEFAULT '' CHECK (length(fallback_reason) <= 2000),
  rubric_version INTEGER NOT NULL DEFAULT 1 CHECK (rubric_version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS project_match_runs_project_created
  ON project_match_runs(project_id, created_at DESC);

COMMIT;