-- Keeps already-migrated development databases aligned with the final
-- seller soft-delete policy. Reapplying this policy is data preserving.
DROP POLICY IF EXISTS appointment_read ON appointments;
DROP POLICY IF EXISTS appointment_update ON appointments;

CREATE POLICY appointment_read ON appointments FOR SELECT TO master_app
  USING(master_admin() OR (owner_id=master_user() AND master_has_area(category)
    AND (deleted_at IS NULL OR deleted_by=master_user())));

CREATE POLICY appointment_update ON appointments FOR UPDATE TO master_app
  USING(master_admin() OR (deleted_at IS NULL AND owner_id=master_user() AND master_has_area(category)))
  WITH CHECK(master_admin() OR (
    owner_id=master_user() AND master_has_area(category)
    AND (deleted_at IS NULL OR (deleted_by=master_user() AND coalesce(opportunity_stage,'') NOT IN ('GANHO','PERDA')))
  ));

GRANT EXECUTE ON FUNCTION master_has_area(text) TO master_app;
