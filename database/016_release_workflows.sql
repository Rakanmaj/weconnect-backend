BEGIN;

CREATE TABLE IF NOT EXISTS platform_settings_versions (
  version INTEGER PRIMARY KEY CHECK (version >= 2),
  settings JSONB NOT NULL,
  actor_id UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS platform_audit (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id UUID NOT NULL REFERENCES users(id),
  action TEXT NOT NULL,
  subject_id UUID,
  detail JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS hiring_candidates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES company_projects(id),
  developer_id UUID NOT NULL REFERENCES developer_profiles(user_id),
  created_by UUID NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'shortlisted' CHECK (status IN ('shortlisted','rejected','hired')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(project_id,developer_id)
);
CREATE INDEX IF NOT EXISTS hiring_candidates_developer_idx ON hiring_candidates(developer_id,created_at DESC);

CREATE TABLE IF NOT EXISTS hiring_interviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_id UUID NOT NULL REFERENCES hiring_candidates(id),
  begins_at TIMESTAMPTZ NOT NULL,
  meeting TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','confirmed','declined','reschedule-requested','cancelled','completed')),
  reply TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS hiring_interviews_open_idx ON hiring_interviews(candidate_id)
  WHERE status IN ('requested','confirmed','reschedule-requested');

CREATE TABLE IF NOT EXISTS hiring_offers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_id UUID NOT NULL REFERENCES hiring_candidates(id),
  position TEXT NOT NULL,
  salary NUMERIC(12,2) NOT NULL CHECK (salary > 0),
  currency CHAR(3) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  terms TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'sent' CHECK (status IN ('sent','accepted','rejected','withdrawn','expired')),
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS hiring_offers_open_idx ON hiring_offers(candidate_id) WHERE status IN ('sent','accepted');

CREATE TABLE IF NOT EXISTS workflow_preferences (
  user_id UUID PRIMARY KEY REFERENCES users(id),
  email_enabled BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE TABLE IF NOT EXISTS workflow_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  company_id UUID REFERENCES company_profiles(user_id),
  event_key TEXT NOT NULL,
  message TEXT NOT NULL,
  href TEXT NOT NULL DEFAULT '',
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id,event_key)
);
CREATE INDEX IF NOT EXISTS workflow_notification_inbox_idx ON workflow_notifications(user_id,created_at DESC);

CREATE TABLE IF NOT EXISTS workflow_mail (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id UUID UNIQUE REFERENCES workflow_notifications(id),
  recipient TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  lease_until TIMESTAMPTZ,
  sent_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS workflow_mail_pending_idx ON workflow_mail(available_at) WHERE sent_at IS NULL;

CREATE TABLE IF NOT EXISTS contact_inquiries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  subject TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS manual_purchases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES company_projects(id),
  match_id UUID NOT NULL REFERENCES project_matches(id),
  submission_ids UUID[] NOT NULL CHECK (cardinality(submission_ids) > 0),
  currency CHAR(3) NOT NULL,
  gross NUMERIC(12,2) NOT NULL CHECK (gross > 0),
  commission_percent NUMERIC(5,2) NOT NULL CHECK (commission_percent BETWEEN 0 AND 100),
  commission NUMERIC(12,2) NOT NULL CHECK (commission >= 0),
  payout NUMERIC(12,2) NOT NULL CHECK (payout >= 0),
  status TEXT NOT NULL DEFAULT 'invoiced' CHECK (status IN ('invoiced','confirmed','reversed')),
  receipt_reference TEXT UNIQUE,
  payout_reference TEXT UNIQUE,
  confirmed_at TIMESTAMPTZ,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK(gross = commission + payout)
);
CREATE UNIQUE INDEX IF NOT EXISTS manual_purchase_active_project_idx ON manual_purchases(project_id) WHERE status <> 'reversed';
CREATE INDEX IF NOT EXISTS manual_purchases_match_idx ON manual_purchases(match_id);

CREATE TABLE IF NOT EXISTS manual_subscriptions (
  company_id UUID PRIMARY KEY REFERENCES company_profiles(user_id),
  plan TEXT NOT NULL CHECK (plan IN ('starter','growth','enterprise')),
  status TEXT NOT NULL CHECK (status IN ('trial','active','ended')),
  valid_until DATE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS project_disputes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id UUID NOT NULL REFERENCES project_matches(id),
  opened_by UUID NOT NULL REFERENCES users(id),
  reason TEXT NOT NULL,
  evidence TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','dismissed')),
  resolution TEXT NOT NULL DEFAULT '',
  resolved_by UUID REFERENCES users(id),
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS project_disputes_open_idx ON project_disputes(match_id) WHERE status='open';

INSERT INTO schema_migrations(name) VALUES ('016_release_workflows') ON CONFLICT DO NOTHING;
COMMIT;
