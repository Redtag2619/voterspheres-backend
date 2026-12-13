-- Expand eligible reference types only; preserve all existing opportunities and owner data.
ALTER TABLE opportunity_entity_links DROP CONSTRAINT IF EXISTS opportunity_entity_links_entity_kind_check;
ALTER TABLE opportunity_entity_links DROP CONSTRAINT IF EXISTS opportunity_entity_kind_v2_check;
ALTER TABLE opportunity_entity_links ADD CONSTRAINT opportunity_entity_kind_v2_check
  CHECK(entity_kind IN ('candidate','consultant','vendor','directory','vendor_payee'));
