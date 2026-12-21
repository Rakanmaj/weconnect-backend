BEGIN;

CREATE TABLE IF NOT EXISTS github_company_reviewers (
  company_id UUID PRIMARY KEY REFERENCES github_connections(owner_id) ON DELETE CASCADE,
  github_user_id BIGINT NOT NULL
);

ALTER TABLE github_publications DROP CONSTRAINT IF EXISTS github_publications_kind_check;
ALTER TABLE github_publications ADD CONSTRAINT github_publications_kind_check
  CHECK (kind IN ('milestone', 'purchase', 'paid-milestone-share'));

INSERT INTO schema_migrations(name) VALUES ('022_github_milestone_collaboration') ON CONFLICT DO NOTHING;
COMMIT;
