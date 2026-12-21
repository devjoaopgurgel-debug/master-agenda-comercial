CREATE OR REPLACE FUNCTION master_internal.lead_workspace_status()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE(
    (
      SELECT CASE
        WHEN c.connection_status::text = 'OPERACIONAL'
          AND (
            NOT c.enabled
            OR c.source_approved_at IS NULL
            OR c.source_approved_by IS NULL
          )
          THEN 'DESABILITADA'
        ELSE c.connection_status::text
      END
      FROM master_internal.integration_connections c
      WHERE c.provider = 'BOTCONVERSA'
        AND c.company_id = '210917'
    ),
    'NAO_CONFIGURADA'
  )
  WHERE master_internal.current_special_access()
    IN ('TECHNICAL_OWNER', 'LEAD_SUPERVISOR')
$$;

REVOKE ALL ON FUNCTION master_internal.lead_workspace_status()
FROM PUBLIC, master_identity_runtime, master_mcp_runtime;

GRANT EXECUTE ON FUNCTION master_internal.lead_workspace_status()
TO master_app;

DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY[
    'anon', 'authenticated', 'service_role'
  ] LOOP
    IF EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = role_name
    ) THEN
      EXECUTE format(
        'REVOKE ALL ON FUNCTION master_internal.lead_workspace_status() FROM %I',
        role_name
      );
    END IF;
  END LOOP;
END;
$$;