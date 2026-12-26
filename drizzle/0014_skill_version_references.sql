-- Immutable version payload only. Existing skills acquire no references or authority.
ALTER TABLE skill_versions ADD COLUMN reference_files jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE skill_versions ADD CONSTRAINT skill_version_reference_envelope CHECK (
  CASE WHEN jsonb_typeof(reference_files) = 'array'
    THEN jsonb_array_length(reference_files) <= 4 AND octet_length(reference_files::text) <= 24576
    ELSE false END
);
