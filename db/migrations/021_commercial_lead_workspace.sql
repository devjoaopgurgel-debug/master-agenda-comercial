ALTER TABLE master_leads.commercial_leads
  ADD COLUMN classification_version integer NOT NULL DEFAULT 0 CHECK (classification_version >= 0);

CREATE FUNCTION master_internal.lead_source_allowed(target uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT master_internal.current_special_access() IN ('TECHNICAL_OWNER', 'LEAD_SUPERVISOR') AND EXISTS (
    SELECT 1 FROM master_internal.integration_connections c
    WHERE c.id = target AND c.source_approved_at IS NOT NULL
      AND c.connection_status <> 'DESABILITADA_SEGURANCA'
  )
$$;

CREATE FUNCTION master_internal.lead_workspace_status()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM master_internal.integration_connections)
    THEN 'DESABILITADA' ELSE 'NAO_CONFIGURADA' END
  WHERE master_internal.current_special_access() IN ('TECHNICAL_OWNER', 'LEAD_SUPERVISOR')
$$;

CREATE FUNCTION master_internal.lead_commercial_parties()
RETURNS TABLE (
  connection_id uuid, profile_id uuid, name text, kind text,
  linked_at timestamptz, ended_at timestamptz, active boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.connection_id, p.id, p.name,
    CASE WHEN p.role = 'VENDEDOR' THEN 'VENDEDOR' ELSE 'SUPERVISAO' END,
    m.linked_at, m.ended_at,
    p.active AND p.status = 'ATIVO' AND m.ended_at IS NULL
      AND (p.role = 'VENDEDOR' OR a.revoked_at IS NULL)
  FROM master_internal.integration_user_mappings m
  JOIN public.profiles p ON p.id = m.profile_id
  LEFT JOIN master_internal.special_access a ON a.profile_id = p.id AND a.access_kind = 'LEAD_SUPERVISOR'
  WHERE master_internal.current_special_access() IN ('TECHNICAL_OWNER', 'LEAD_SUPERVISOR')
    AND master_internal.lead_source_allowed(m.connection_id)
    AND (p.role = 'VENDEDOR' OR a.profile_id IS NOT NULL)
$$;

CREATE POLICY commercial_leads_approved_source ON master_leads.commercial_leads
  AS RESTRICTIVE FOR SELECT TO master_app
  USING (master_internal.lead_source_allowed(connection_id));
CREATE POLICY lead_events_approved_source ON master_leads.lead_events
  AS RESTRICTIVE FOR SELECT TO master_app
  USING (EXISTS (SELECT 1 FROM master_leads.commercial_leads l WHERE l.id = lead_id));

REVOKE SELECT ON master_leads.commercial_leads, master_leads.lead_events FROM master_app;
GRANT SELECT (id, connection_id, display_name, segment, services, event_date, captured_at,
  case_status, responsibility, responsible_user_id, self_service, information_status,
  last_observed_at, classification_version) ON master_leads.commercial_leads TO master_app;
GRANT SELECT (id, lead_id, source, event_type, occurred_at, observed_at,
  previous_responsible_id, next_responsible_id, actor_user_id)
  ON master_leads.lead_events TO master_app;

CREATE VIEW master_leads.commercial_timeline WITH (security_invoker = true) AS
WITH parties AS MATERIALIZED (SELECT * FROM master_internal.lead_commercial_parties())
SELECT e.id, e.lead_id, e.event_type, e.source, e.occurred_at, e.observed_at,
  coalesce(e.occurred_at, e.observed_at) AS event_at,
  e.source = 'EVENTO_ORIGEM' AND e.occurred_at IS NOT NULL AS confirmed,
  previous.profile_id AS previous_id, previous.name AS previous_name, previous.kind AS previous_kind,
  next_party.profile_id AS next_id, next_party.name AS next_name, next_party.kind AS next_kind,
  CASE WHEN e.source IN ('EVENTO_ORIGEM', 'CLASSIFICACAO_LOCAL') AND e.occurred_at IS NOT NULL
    THEN actor.name END AS actor_name
FROM master_leads.lead_events e
JOIN master_leads.commercial_leads l ON l.id = e.lead_id
LEFT JOIN LATERAL (
  SELECT p.profile_id, p.name, p.kind FROM parties p
  WHERE p.connection_id = l.connection_id AND p.profile_id = e.previous_responsible_id
    AND p.linked_at <= coalesce(e.occurred_at, e.observed_at)
    AND (p.ended_at IS NULL OR p.ended_at > coalesce(e.occurred_at, e.observed_at))
  ORDER BY p.linked_at DESC LIMIT 1
) previous ON true
LEFT JOIN LATERAL (
  SELECT p.profile_id, p.name, p.kind FROM parties p
  WHERE p.connection_id = l.connection_id AND p.profile_id = e.next_responsible_id
    AND p.linked_at <= coalesce(e.occurred_at, e.observed_at)
    AND (p.ended_at IS NULL OR p.ended_at > coalesce(e.occurred_at, e.observed_at))
  ORDER BY p.linked_at DESC LIMIT 1
) next_party ON true
LEFT JOIN public.profiles actor ON actor.id = e.actor_user_id;

CREATE VIEW master_leads.commercial_workspace WITH (security_invoker = true) AS
WITH parties AS MATERIALIZED (SELECT * FROM master_internal.lead_commercial_parties() WHERE active)
SELECT l.id, l.display_name, l.segment, l.services, l.event_date, l.captured_at,
  l.case_status, l.responsibility, l.information_status, l.last_observed_at, l.self_service,
  l.classification_version, p.profile_id AS responsible_id, p.name AS responsible_name,
  CASE WHEN l.case_status = 'ENCERRADO' THEN 'ENCERRADO'
       WHEN l.case_status = 'ABERTO' AND l.information_status <> 'AGUARDANDO_CONFIRMACAO'
          AND l.responsibility = 'SUPERVISAO' AND p.kind = 'SUPERVISAO'
         THEN CASE WHEN l.self_service THEN 'ATENDIMENTO_PROPRIO' ELSE 'PENDENCIA' END
       WHEN l.case_status = 'ABERTO' AND l.information_status <> 'AGUARDANDO_CONFIRMACAO'
          AND l.responsibility = 'VENDEDOR' AND p.kind = 'VENDEDOR' THEN 'DISTRIBUIDO'
       WHEN l.responsibility = 'OUTRO_SETOR' THEN 'OUTRO_SETOR'
       ELSE 'SEM_CONFIRMACAO' END AS state
FROM master_leads.commercial_leads l
LEFT JOIN parties p ON p.connection_id = l.connection_id AND p.profile_id = l.responsible_user_id
  AND p.kind = l.responsibility;

CREATE INDEX commercial_leads_captured ON master_leads.commercial_leads (captured_at DESC, id);
CREATE INDEX lead_events_commercial_time ON master_leads.lead_events
  (coalesce(occurred_at, observed_at), id);

CREATE FUNCTION master_internal.reconcile_lead_classification()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  -- Apply only an already accepted source state. An unavailable observation alone
  -- leaves the last confirmed assignment and the local classification intact.
  IF (NEW.case_status, NEW.responsibility, NEW.responsible_user_id)
      IS DISTINCT FROM (OLD.case_status, OLD.responsibility, OLD.responsible_user_id)
     AND (NEW.case_status <> 'ABERTO' OR NEW.responsibility <> 'SUPERVISAO'
       OR NEW.responsible_user_id IS DISTINCT FROM OLD.responsible_user_id) THEN
    NEW.self_service := false;
  END IF;
  IF (NEW.case_status, NEW.responsibility, NEW.responsible_user_id, NEW.self_service, NEW.information_status)
     IS DISTINCT FROM
     (OLD.case_status, OLD.responsibility, OLD.responsible_user_id, OLD.self_service, OLD.information_status) THEN
    NEW.classification_version := OLD.classification_version + 1;
  ELSE
    NEW.classification_version := OLD.classification_version;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER reconcile_lead_classification BEFORE UPDATE ON master_leads.commercial_leads
  FOR EACH ROW EXECUTE FUNCTION master_internal.reconcile_lead_classification();

CREATE FUNCTION master_internal.set_lead_self_service(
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
     OR item.last_observed_at < recorded - interval '24 hours' THEN
    RAISE EXCEPTION 'A demanda não tem atribuição vigente e confirmada.' USING ERRCODE = '55000';
  END IF;
  PERFORM 1 FROM master_internal.integration_user_mappings m
    WHERE m.connection_id = item.connection_id AND m.profile_id = actor
      AND m.ended_at IS NULL AND m.linked_at <= recorded FOR SHARE;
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

REVOKE ALL ON FUNCTION master_internal.lead_source_allowed(uuid), master_internal.lead_workspace_status(),
  master_internal.lead_commercial_parties(), master_internal.reconcile_lead_classification(),
  master_internal.set_lead_self_service(uuid, boolean, integer, uuid) FROM PUBLIC, master_identity_runtime;
REVOKE ALL ON master_leads.commercial_timeline, master_leads.commercial_workspace FROM PUBLIC, master_identity_runtime;
DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION master_internal.lead_source_allowed(uuid), master_internal.lead_workspace_status(), master_internal.lead_commercial_parties(), master_internal.reconcile_lead_classification(), master_internal.set_lead_self_service(uuid, boolean, integer, uuid) FROM %I', role_name);
      EXECUTE format('REVOKE ALL ON master_leads.commercial_timeline, master_leads.commercial_workspace FROM %I', role_name);
    END IF;
  END LOOP;
END;
$$;
GRANT EXECUTE ON FUNCTION master_internal.lead_source_allowed(uuid), master_internal.lead_workspace_status(),
  master_internal.lead_commercial_parties(), master_internal.set_lead_self_service(uuid, boolean, integer, uuid)
  TO master_app;
GRANT SELECT ON master_leads.commercial_timeline, master_leads.commercial_workspace TO master_app;
