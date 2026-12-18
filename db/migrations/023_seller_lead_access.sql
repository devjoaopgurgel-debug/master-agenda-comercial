ALTER TABLE master_leads.commercial_leads
  ADD COLUMN commercial_scope_confirmed_at timestamptz;

CREATE FUNCTION master_leads.read_own_commercial_leads()
RETURNS TABLE (
  id uuid,
  display_name varchar,
  segment text,
  services text[],
  event_date date,
  captured_at timestamptz,
  last_observed_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT
    l.id,
    l.display_name,
    l.segment,
    l.services,
    l.event_date,
    l.captured_at,
    l.last_observed_at
  FROM master_leads.commercial_leads l
  JOIN master_internal.integration_connections c
    ON c.id = l.connection_id
    AND c.company_id = l.company_id
  JOIN public.profiles p
    ON p.id = l.responsible_user_id
  WHERE p.id = public.master_user()
    AND p.role = 'VENDEDOR'
    AND p.active
    AND p.status = 'ATIVO'
    AND EXISTS (
      SELECT 1
      FROM public.sessions s
      WHERE s.user_id = p.id
        AND s.token_hash = nullif(
          current_setting('app.session_token_hash', true), ''
        )
        AND s.expires_at > statement_timestamp()
    )
    AND c.provider = 'BOTCONVERSA'
    AND c.company_id = '210917'
    AND c.authorization_mode = 'SOMENTE_LEITURA'
    AND c.enabled
    AND c.connection_status = 'OPERACIONAL'
    AND c.source_approved_at IS NOT NULL
    AND l.case_status = 'ABERTO'
    AND l.responsibility = 'VENDEDOR'
    AND l.information_status = 'CONFIRMADA'
    AND l.last_observed_at BETWEEN
      statement_timestamp() - interval '5 minutes'
      AND statement_timestamp()
    AND l.commercial_scope_confirmed_at = l.last_observed_at
    AND EXISTS (
      SELECT 1
      FROM master_internal.integration_user_mappings m
      WHERE m.connection_id = c.id
        AND m.profile_id = p.id
        AND m.ended_at IS NULL
    )
  ORDER BY l.captured_at DESC, l.id
$$;

REVOKE ALL ON FUNCTION
  master_leads.read_own_commercial_leads()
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
        'REVOKE ALL ON FUNCTION master_leads.read_own_commercial_leads() FROM %I',
        role_name
      );
    END IF;
  END LOOP;
END;
$$;

GRANT EXECUTE ON FUNCTION
  master_leads.read_own_commercial_leads()
  TO master_app;
