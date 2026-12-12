-- Add source links to existing Revenue Pipeline deals; no source records are changed.
CREATE UNIQUE INDEX IF NOT EXISTS revenue_pipeline_deals_firm_id_id_workflow
  ON revenue_pipeline_deals(firm_id,id);
CREATE TABLE IF NOT EXISTS opportunity_entity_links (
  deal_id INTEGER PRIMARY KEY,
  firm_id INTEGER NOT NULL,
  entity_kind TEXT NOT NULL CHECK(entity_kind IN ('candidate','consultant','vendor','directory')),
  entity_key TEXT NOT NULL,
  owner_user_id INTEGER NOT NULL REFERENCES users(id),
  workspace_id INTEGER REFERENCES workspaces(id),
  created_by_user_id INTEGER NOT NULL REFERENCES users(id),
  reviewed_source JSONB NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT opportunity_deal_tenant_fk FOREIGN KEY(firm_id,deal_id)
    REFERENCES revenue_pipeline_deals(firm_id,id) ON DELETE CASCADE,
  CONSTRAINT opportunity_exact_entity_once UNIQUE(firm_id,entity_kind,entity_key)
);
