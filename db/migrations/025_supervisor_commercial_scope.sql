CREATE FUNCTION master_internal.lead_active_commercial_scope(target uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT
    COALESCE(master_internal.current_special_access()::text, '') IN (
      'TECHNICAL_OWNER', 'LEAD_SUPERVISOR'
    )
    AND EXISTS (
      SELECT 1
      FROM master_leads.commercial_leads l
      JOIN master_internal.integration_connections c
        ON c.id = l.connection_id
        AND c.company_id = l.company_id
      JOIN public.profiles p
        ON p.id = l.responsible_user_id
      WHERE l.id = target
        AND c.provider = 'BOTCONVERSA'
        AND c.company_id = '210917'
        AND c.authorization_mode = 'SOMENTE_LEITURA'
        AND c.enabled
        AND c.connection_status = 'OPERACIONAL'
        AND c.source_approved_at IS NOT NULL
        AND l.case_status = 'ABERTO'
        AND l.information_status = 'CONFIRMADA'
        AND l.last_observed_at BETWEEN
          statement_timestamp() - interval '5 minutes'
          AND statement_timestamp()
        AND l.commercial_scope_confirmed_at = l.last_observed_at
        AND p.active
        AND p.status = 'ATIVO'
        AND (
          (l.responsibility = 'VENDEDOR' AND p.role = 'VENDEDOR')
          OR (
            l.responsibility = 'SUPERVISAO'
            AND p.role = 'ADMIN'
            AND EXISTS (
              SELECT 1
              FROM master_internal.special_access a
              WHERE a.profile_id = p.id
                AND a.access_kind = 'LEAD_SUPERVISOR'
                AND a.revoked_at IS NULL
            )
          )
        )
        AND EXISTS (
          SELECT 1
          FROM master_internal.integration_user_mappings m
          WHERE m.connection_id = c.id
            AND m.profile_id = p.id
            AND m.ended_at IS NULL
            AND m.linked_at <= l.last_observed_at
        )
    ) IS TRUE;
$$;

REVOKE ALL ON FUNCTION
  master_internal.lead_active_commercial_scope(uuid)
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
        'REVOKE ALL ON FUNCTION master_internal.lead_active_commercial_scope(uuid) FROM %I',
        role_name
      );
    END IF;
  END LOOP;
END;
$$;

GRANT EXECUTE ON FUNCTION
  master_internal.lead_active_commercial_scope(uuid)
TO master_app;

CREATE VIEW master_leads.active_commercial_workspace
WITH (security_invoker = true) AS
SELECT w.*
FROM master_leads.commercial_workspace w
WHERE master_internal.lead_active_commercial_scope(w.id)
  AND w.state IN (
    'PENDENCIA',
    'ATENDIMENTO_PROPRIO',
    'DISTRIBUIDO'
  );

REVOKE ALL ON master_leads.active_commercial_workspace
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
        'REVOKE ALL ON master_leads.active_commercial_workspace FROM %I',
        role_name
      );
    END IF;
  END LOOP;
END;
$$;

GRANT SELECT ON master_leads.active_commercial_workspace
TO master_app;


CREATE OR REPLACE FUNCTION master_internal.set_lead_self_service(
  target uuid, claim boolean, expected_version integer, request_id uuid
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  item master_leads.commercial_leads%ROWTYPE;
  operation text;
  actor uuid := public.master_user();
  recorded timestamptz;
  prior master_leads.lead_events%ROWTYPE;
BEGIN
  IF master_internal.current_special_access() IS DISTINCT FROM 'LEAD_SUPERVISOR' THEN
    RAISE EXCEPTION 'Acesso não autorizado.' USING ERRCODE = '42501';
  END IF;
  IF target IS NULL OR claim IS NULL OR expected_version IS NULL OR expected_version < 0 OR request_id IS NULL THEN
    RAISE EXCEPTION 'Solicitação inválida.' USING ERRCODE = '22023';
  END IF;
  LOCK TABLE public.profiles IN ROW EXCLUSIVE MODE;
  SELECT * INTO item FROM master_leads.commercial_leads l
    WHERE l.id = target AND master_internal.lead_source_allowed(l.connection_id) FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Demanda não encontrada.' USING ERRCODE = 'P0002';
  END IF;
  IF master_internal.current_special_access() IS DISTINCT FROM 'LEAD_SUPERVISOR' THEN
    RAISE EXCEPTION 'Acesso não autorizado.' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM master_internal.integration_connections c WHERE c.id = item.connection_id
    AND c.source_approved_at IS NOT NULL AND c.connection_status <> 'DESABILITADA_SEGURANCA' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Demanda não encontrada.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT master_internal.lead_active_commercial_scope(target) THEN
    RAISE EXCEPTION 'Demanda comercial indisponivel.' USING ERRCODE = 'P0002';
  END IF;

  operation := CASE WHEN claim THEN 'ATENDIMENTO_PROPRIO' ELSE 'RETORNO_PENDENCIA' END;
  SELECT * INTO prior FROM master_leads.lead_events
    WHERE lead_id = target AND source = 'CLASSIFICACAO_LOCAL' AND event_key = request_id::text;
  IF FOUND THEN
    IF prior.event_type = operation AND prior.actor_user_id = actor THEN RETURN; END IF;
    RAISE EXCEPTION 'Solicitação já utilizada.' USING ERRCODE = '40001';
  END IF;
  IF item.classification_version <> expected_version OR item.self_service = claim THEN
    RAISE EXCEPTION 'A demanda mudou.' USING ERRCODE = '40001';
  END IF;
  recorded := clock_timestamp();
  IF item.case_status <> 'ABERTO' OR item.responsibility <> 'SUPERVISAO'
     OR item.responsible_user_id IS DISTINCT FROM actor
     OR item.information_status <> 'CONFIRMADA'
     OR item.last_observed_at IS NULL OR item.last_observed_at > recorded
     OR item.last_observed_at < recorded - interval '5 minutes' THEN
    RAISE EXCEPTION 'A demanda não tem atribuição vigente e confirmada.' USING ERRCODE = '55000';
  END IF;
  PERFORM 1 FROM master_internal.integration_user_mappings m
    WHERE m.connection_id = item.connection_id AND m.profile_id = actor
      AND m.ended_at IS NULL AND m.linked_at <= item.last_observed_at FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'A demanda não tem atribuição vigente e confirmada.' USING ERRCODE = '55000';
  END IF;
  UPDATE master_leads.commercial_leads SET self_service = claim WHERE id = target;
  INSERT INTO master_leads.lead_events
    (lead_id, source, event_key, event_type, occurred_at, observed_at,
     previous_responsible_id, next_responsible_id, actor_user_id)
  VALUES (target, 'CLASSIFICACAO_LOCAL', request_id::text, operation, recorded, recorded, actor, actor, actor);
END;
$$;


CREATE OR REPLACE FUNCTION master_leads.read_own_commercial_leads()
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
        AND m.ended_at IS NULL AND m.linked_at <= l.last_observed_at
    )
  ORDER BY l.captured_at DESC, l.id
$$;


-- Restrict direct reads to currently confirmed commercial leads.

CREATE POLICY commercial_leads_active_scope
ON master_leads.commercial_leads
AS RESTRICTIVE
FOR SELECT TO master_app
USING (
  master_internal.lead_active_commercial_scope(id)
);

CREATE POLICY lead_events_active_scope
ON master_leads.lead_events
AS RESTRICTIVE
FOR SELECT TO master_app
USING (
  master_internal.lead_active_commercial_scope(lead_id)
);
