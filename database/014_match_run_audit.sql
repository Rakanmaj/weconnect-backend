-- Extended audit fields for project matching runs.
BEGIN;

ALTER TABLE project_match_runs
  ADD COLUMN IF NOT EXISTS execution_status TEXT NOT NULL DEFAULT 'algorithm'
    CHECK (execution_status IN ('algorithm', 'live_ai', 'mock', 'fallback', 'failed')),
  ADD COLUMN IF NOT EXISTS ai_succeeded BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS duration_ms INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  ADD COLUMN IF NOT EXISTS finished_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS error_message TEXT NOT NULL DEFAULT '' CHECK (length(error_message) <= 2000);

COMMIT;