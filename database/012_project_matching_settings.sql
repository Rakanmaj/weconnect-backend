-- Per-project matching eligibility (no global junior-only gate).
BEGIN;

ALTER TABLE company_projects
  ADD COLUMN IF NOT EXISTS matching_experience_max SMALLINT
    CHECK (matching_experience_max IS NULL OR matching_experience_max BETWEEN 0 AND 60);

ALTER TABLE company_projects
  ADD COLUMN IF NOT EXISTS matching_pool_size SMALLINT NOT NULL DEFAULT 20
    CHECK (matching_pool_size BETWEEN 5 AND 50);

COMMENT ON COLUMN company_projects.matching_experience_max IS
  'When set, only developers with years_experience <= this value are eligible (e.g. 3 for junior). NULL = no cap.';
COMMENT ON COLUMN company_projects.matching_pool_size IS
  'Maximum candidates passed to AI reranking after initial scoring (default 20).';

COMMIT;