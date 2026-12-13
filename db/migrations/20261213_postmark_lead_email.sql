-- Existing beta approval semantics: one exact email, never a domain-wide approval.
CREATE TABLE IF NOT EXISTS beta_access_approvals (
 id SERIAL PRIMARY KEY,email TEXT,domain TEXT,access_type TEXT NOT NULL DEFAULT 'email',
 is_active BOOLEAN DEFAULT true,approved_by_user_id INTEGER,approved_by_email TEXT,notes TEXT,
 created_at TIMESTAMP DEFAULT NOW(),updated_at TIMESTAMP DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_beta_access_approvals_email
 ON beta_access_approvals(LOWER(email)) WHERE email IS NOT NULL;
CREATE TABLE IF NOT EXISTS enterprise_lead_email_events (
 id BIGSERIAL PRIMARY KEY,
 lead_id INTEGER NOT NULL REFERENCES enterprise_leads(id),
 actor_user_id INTEGER NOT NULL REFERENCES users(id),
 request_id UUID NOT NULL,
 request_hash TEXT NOT NULL,
 purpose TEXT NOT NULL CHECK(purpose IN ('invitation','follow_up')),
 recipient_email TEXT NOT NULL,
 subject TEXT NOT NULL,
 email_status TEXT NOT NULL CHECK(email_status IN ('pending','accepted','failed','unknown','unknown_reviewed')),
 provider_message_id TEXT,error_code TEXT,
 reviewed_by_user_id INTEGER REFERENCES users(id),review_note TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),completed_at TIMESTAMPTZ,
 UNIQUE(actor_user_id,request_id)
);
CREATE INDEX IF NOT EXISTS enterprise_lead_email_events_lead ON enterprise_lead_email_events(lead_id,id DESC);
