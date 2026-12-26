DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM skill_versions v JOIN skills s ON s.id=v.skill_id WHERE s.id='46440000-0000-4000-8000-000000000002' AND s.status='active' AND s.current_version=1 AND v.instructions='Original text.' AND v.reference_files='[]'::jsonb) THEN RAISE EXCEPTION 'legacy skill changed'; END IF;
  BEGIN
    UPDATE skill_versions SET reference_files='{}'::jsonb WHERE skill_id='46440000-0000-4000-8000-000000000002';
    RAISE EXCEPTION 'non-array permitted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE skill_versions SET reference_files='[1,2,3,4,5]'::jsonb WHERE skill_id='46440000-0000-4000-8000-000000000002';
    RAISE EXCEPTION 'excess files permitted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE skill_versions SET reference_files=jsonb_build_array(repeat('x',25000)) WHERE skill_id='46440000-0000-4000-8000-000000000002';
    RAISE EXCEPTION 'oversized envelope permitted';
  EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
