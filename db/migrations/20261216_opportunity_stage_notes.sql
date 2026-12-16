-- Existing note text is not moved, cleared, or assigned to an inferred earlier stage.
-- Empty maps are expanded from the current-stage columns when read or next saved.
ALTER TABLE public.opportunity_entity_links
  ADD COLUMN IF NOT EXISTS stage_notes JSONB NOT NULL DEFAULT '{}'::jsonb;
