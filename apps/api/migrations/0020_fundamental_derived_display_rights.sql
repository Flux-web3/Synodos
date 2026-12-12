-- Build 4: distinguish permission to display source-derived analysis from permission to display source titles.
-- Existing rights versions fail closed (false); owners must publish a new rights version where allowed.
ALTER TABLE intel_source_rights
  ADD COLUMN can_display_derived boolean NOT NULL DEFAULT false;

ALTER TABLE intel_source_rights
  ADD CONSTRAINT intel_source_rights_display_derived_requires_derive
  CHECK (NOT can_display_derived OR can_derive);
