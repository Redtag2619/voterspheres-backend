CREATE TABLE IF NOT EXISTS google_client_inbox_connection (
 mailbox TEXT PRIMARY KEY CHECK (mailbox='info@voterspheres.org'),
 refresh_token_encrypted TEXT NOT NULL, connected_by INTEGER NOT NULL REFERENCES users(id),
 generation TEXT NOT NULL, connected_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS google_client_inbox_oauth (
 state_hash TEXT PRIMARY KEY, actor_user_id INTEGER NOT NULL REFERENCES users(id),
 verifier_encrypted TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS google_client_inbox_replies (
 id BIGSERIAL PRIMARY KEY, actor_user_id INTEGER NOT NULL REFERENCES users(id),
 request_id UUID NOT NULL, request_hash TEXT NOT NULL, thread_id TEXT NOT NULL,
 recipient_email TEXT NOT NULL, subject TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('pending','accepted','unknown','reviewed')),
 provider_message_id TEXT, review_note TEXT, reviewed_by INTEGER REFERENCES users(id),
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), completed_at TIMESTAMPTZ,
 UNIQUE(actor_user_id,request_id)
);
CREATE INDEX IF NOT EXISTS google_client_inbox_replies_thread ON google_client_inbox_replies(thread_id,id DESC);
