CREATE FUNCTION master_internal.invalidate_commercial_scope()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF (
    NEW.connection_id,
    NEW.company_id,
    NEW.external_contact_id,
    NEW.external_chat_id,
    NEW.case_status,
    NEW.responsibility,
    NEW.responsible_user_id,
    NEW.information_status,
    NEW.last_observed_at
  ) IS DISTINCT FROM (
    OLD.connection_id,
    OLD.company_id,
    OLD.external_contact_id,
    OLD.external_chat_id,
    OLD.case_status,
    OLD.responsibility,
    OLD.responsible_user_id,
    OLD.information_status,
    OLD.last_observed_at
  ) THEN
    NEW.commercial_scope_confirmed_at := NULL;
  END IF;

  IF NEW.case_status <> 'ABERTO'
    OR NEW.responsibility NOT IN ('SUPERVISAO', 'VENDEDOR')
    OR NEW.information_status <> 'CONFIRMADA'
    OR NEW.last_observed_at IS NULL
    OR NEW.commercial_scope_confirmed_at
       IS DISTINCT FROM NEW.last_observed_at
  THEN
    NEW.commercial_scope_confirmed_at := NULL;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER invalidate_commercial_scope
BEFORE UPDATE ON master_leads.commercial_leads
FOR EACH ROW
EXECUTE FUNCTION master_internal.invalidate_commercial_scope();

REVOKE ALL ON FUNCTION
  master_internal.invalidate_commercial_scope()
FROM PUBLIC, master_app, master_identity_runtime,
     master_mcp_runtime;

DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY
    ARRAY['anon', 'authenticated', 'service_role']
  LOOP
    IF EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles
      WHERE rolname = role_name
    ) THEN
      EXECUTE format(
        'REVOKE ALL ON FUNCTION master_internal.invalidate_commercial_scope() FROM %I',
        role_name
      );
    END IF;
  END LOOP;
END;
$$;