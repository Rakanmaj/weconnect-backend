BEGIN;

CREATE TABLE IF NOT EXISTS github_connections (
  owner_id UUID PRIMARY KEY REFERENCES users(id),
  installation_id BIGINT NOT NULL,
  github_owner_id BIGINT NOT NULL,
  github_login TEXT NOT NULL,
  github_type TEXT NOT NULL CHECK (github_type IN ('User','Organization')),
  connected_by UUID NOT NULL REFERENCES users(id),
  connected_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS github_connection_requests (
  state_hash TEXT PRIMARY KEY,
  actor_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  github_login TEXT,
  verifier TEXT NOT NULL,
  return_path TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW()+INTERVAL '10 minutes'
);
CREATE INDEX IF NOT EXISTS github_connection_requests_expiry ON github_connection_requests(expires_at);

CREATE TABLE IF NOT EXISTS github_publications (
  kind TEXT NOT NULL CHECK (kind IN ('milestone','purchase')),
  subject_id UUID NOT NULL,
  installation_id BIGINT NOT NULL,
  repository_name TEXT NOT NULL UNIQUE,
  marker UUID NOT NULL DEFAULT gen_random_uuid(),
  github_repository_id BIGINT,
  last_commit TEXT,
  PRIMARY KEY(kind,subject_id,installation_id)
);

INSERT INTO schema_migrations(name) VALUES ('021_github_publishing') ON CONFLICT DO NOTHING;
COMMIT;
