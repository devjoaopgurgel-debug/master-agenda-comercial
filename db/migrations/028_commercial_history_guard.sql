-- Scope source access to the one approved company, including historical reads.
CREATE OR REPLACE FUNCTION master_internal.lead_source_allowed(target uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT master_internal.current_special_access() IN ('TECHNICAL_OWNER','LEAD_SUPERVISOR')
    AND EXISTS (
      SELECT 1 FROM master_internal.integration_connections c
      WHERE c.id=target AND c.provider='BOTCONVERSA' AND c.company_id='210917'
        AND c.authorization_mode='SOMENTE_LEITURA'
        AND c.source_approved_at IS NOT NULL AND c.source_approved_by IS NOT NULL
        AND c.connection_status NOT IN ('DESABILITADA_SEGURANCA','NAO_CONFIGURADA')
    )
$$;

-- Old event projections cannot expose unverified events on commercial reentry.
CREATE FUNCTION master_internal.lead_event_is_verified(target uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM master_leads.verified_commercial_history h
    WHERE h.source_event_id=target
      AND master_internal.lead_active_commercial_scope(h.lead_id)
      AND master_internal.lead_source_allowed(h.connection_id)
  )
$$;
REVOKE ALL ON FUNCTION master_internal.lead_event_is_verified(uuid)
FROM PUBLIC, master_identity_runtime, master_mcp_runtime;
GRANT EXECUTE ON FUNCTION master_internal.lead_event_is_verified(uuid) TO master_app;
CREATE POLICY lead_events_verified_scope ON master_leads.lead_events
AS RESTRICTIVE FOR SELECT TO master_app
USING (master_internal.lead_event_is_verified(id));

-- The historical read projection continues to use immutable snapshots.
CREATE OR REPLACE VIEW master_leads.commercial_timeline WITH (security_invoker = true) AS
SELECT h.id,h.lead_id,h.event_type,h.source,h.occurred_at,h.observed_at,
  h.event_at,h.confirmed,h.previous_id,h.previous_name::text,h.previous_kind,
  h.next_id,h.next_name::text,h.next_kind,h.actor_name::text
FROM master_leads.commercial_history_workspace h
JOIN master_leads.commercial_leads l ON l.id=h.lead_id;

CREATE TRIGGER protect_verified_history_truncate
BEFORE TRUNCATE ON master_leads.verified_commercial_history
FOR EACH STATEMENT EXECUTE FUNCTION master_internal.protect_verified_history();

-- Keep the originally approved self-service operation and capture only the
-- event created by this transaction, while all scope locks are still held.
CREATE OR REPLACE FUNCTION master_internal.set_lead_self_service(
  target uuid, claim boolean, expected_version integer, request_id uuid
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  item master_leads.commercial_leads%ROWTYPE;
  operation text;
  actor uuid := public.master_user();
  recorded timestamptz;
  prior master_leads.lead_events%ROWTYPE;
  event_id uuid;
  actor_name text;
BEGIN
  IF master_internal.current_special_access() IS DISTINCT FROM 'LEAD_SUPERVISOR' THEN
    RAISE EXCEPTION 'Acesso não autorizado.' USING ERRCODE = '42501';
  END IF;
  IF target IS NULL OR claim IS NULL OR expected_version IS NULL OR expected_version < 0 OR request_id IS NULL THEN
    RAISE EXCEPTION 'Solicitação inválida.' USING ERRCODE = '22023';
  END IF;
  LOCK TABLE public.profiles IN ROW EXCLUSIVE MODE;
  -- Serialize with identity updates and session deletion; access revocation
  -- also takes the incompatible profiles table lock.
  SELECT p.name INTO actor_name
  FROM public.profiles p
  JOIN public.sessions s ON s.user_id=p.id
  WHERE p.id=actor AND p.active AND p.status='ATIVO' AND p.role='ADMIN'
    AND s.token_hash=nullif(current_setting('app.session_token_hash',true),'')
    AND s.expires_at>clock_timestamp()
  FOR SHARE OF p,s;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Acesso não autorizado.' USING ERRCODE='42501';
  END IF;
  SELECT * INTO item FROM master_leads.commercial_leads l
    WHERE l.id = target AND master_internal.lead_source_allowed(l.connection_id) FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Demanda não encontrada.' USING ERRCODE = 'P0002';
  END IF;
  IF master_internal.current_special_access() IS DISTINCT FROM 'LEAD_SUPERVISOR' THEN
    RAISE EXCEPTION 'Acesso não autorizado.' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM master_internal.integration_connections c WHERE c.id = item.connection_id
    AND c.company_id='210917' AND c.provider='BOTCONVERSA'
    AND c.source_approved_at IS NOT NULL AND c.source_approved_by IS NOT NULL
    AND c.enabled AND c.connection_status='OPERACIONAL' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Demanda não encontrada.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT master_internal.lead_active_commercial_scope(target) THEN
    RAISE EXCEPTION 'Demanda comercial indisponível.' USING ERRCODE = 'P0002';
  END IF;

  operation := CASE WHEN claim THEN 'ATENDIMENTO_PROPRIO' ELSE 'RETORNO_PENDENCIA' END;
  SELECT * INTO prior FROM master_leads.lead_events
    WHERE lead_id = target AND source = 'CLASSIFICACAO_LOCAL' AND event_key = request_id::text;
  IF FOUND THEN
    IF prior.event_type = operation AND prior.actor_user_id = actor
      AND EXISTS (SELECT 1 FROM master_leads.verified_commercial_history h
        WHERE h.source_event_id=prior.id) THEN RETURN; END IF;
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
  -- Recheck expiry after waiting on the mapping lock.
  recorded := clock_timestamp();
  IF item.last_observed_at < recorded - interval '5 minutes'
     OR NOT EXISTS (SELECT 1 FROM public.sessions s
       WHERE s.user_id=actor AND s.token_hash=nullif(current_setting('app.session_token_hash',true),'')
         AND s.expires_at>recorded) THEN
    RAISE EXCEPTION 'A demanda não tem atribuição vigente e confirmada.' USING ERRCODE='55000';
  END IF;
  UPDATE master_leads.commercial_leads SET self_service = claim WHERE id = target;
  INSERT INTO master_leads.lead_events
    (lead_id, source, event_key, event_type, occurred_at, observed_at,
     previous_responsible_id, next_responsible_id, actor_user_id)
  VALUES (target, 'CLASSIFICACAO_LOCAL', request_id::text, operation, recorded, recorded, actor, actor, actor)
  RETURNING id INTO event_id;
  INSERT INTO master_leads.verified_commercial_history (
    lead_id,source_event_id,connection_id,company_id,display_name,segment,services,event_date,
    source,event_type,occurred_at,observed_at,previous_responsible_id,next_responsible_id,
    actor_user_id,scope_verified_at,recorded_at,previous_name,next_name,actor_name,previous_kind,next_kind
  ) VALUES (
    item.id,event_id,item.connection_id,item.company_id,item.display_name,item.segment,item.services,item.event_date,
    'CLASSIFICACAO_LOCAL',operation,recorded,recorded,actor,actor,actor,
    item.commercial_scope_confirmed_at,recorded,actor_name,actor_name,actor_name,'SUPERVISAO','SUPERVISAO'
  );
END;
$$;



CREATE OR REPLACE FUNCTION master_internal.invalidate_commercial_scope()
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
    NEW.last_observed_at,
    NEW.demand_key, NEW.captured_at, NEW.display_name, NEW.segment, NEW.services, NEW.event_date
  ) IS DISTINCT FROM (
    OLD.connection_id,
    OLD.company_id,
    OLD.external_contact_id,
    OLD.external_chat_id,
    OLD.case_status,
    OLD.responsibility,
    OLD.responsible_user_id,
    OLD.information_status,
    OLD.last_observed_at,
    OLD.demand_key, OLD.captured_at, OLD.display_name, OLD.segment, OLD.services, OLD.event_date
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



DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role']
  LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION master_internal.lead_event_is_verified(uuid) FROM %I',role_name);
    END IF;
  END LOOP;
END;
$$;

-- A verified snapshot must match the facts of its source event. Lock that
-- event while capturing it and protect it from later alteration.
CREATE FUNCTION master_internal.validate_verified_event()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE original master_leads.lead_events%ROWTYPE;
BEGIN
  SELECT * INTO original FROM master_leads.lead_events
    WHERE id=NEW.source_event_id AND lead_id=NEW.lead_id FOR SHARE;
  IF NOT FOUND OR
    (original.source,original.event_type,original.occurred_at,original.observed_at,
     original.previous_responsible_id,original.next_responsible_id,original.actor_user_id)
    IS DISTINCT FROM
    (NEW.source,NEW.event_type,NEW.occurred_at,NEW.observed_at,
     NEW.previous_responsible_id,NEW.next_responsible_id,NEW.actor_user_id)
  THEN
    RAISE EXCEPTION 'O histórico diverge do evento registrado.' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER validate_verified_event BEFORE INSERT ON master_leads.verified_commercial_history
FOR EACH ROW EXECUTE FUNCTION master_internal.validate_verified_event();

CREATE FUNCTION master_internal.protect_verified_source_event()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM master_leads.verified_commercial_history WHERE source_event_id=OLD.id) THEN
    RAISE EXCEPTION 'Evento comercial verificado protegido.' USING ERRCODE='42501';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER protect_verified_source_event BEFORE UPDATE OR DELETE ON master_leads.lead_events
FOR EACH ROW EXECUTE FUNCTION master_internal.protect_verified_source_event();

REVOKE ALL ON FUNCTION master_internal.validate_verified_event(),
  master_internal.protect_verified_source_event()
FROM PUBLIC, master_app, master_identity_runtime, master_mcp_runtime;
DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role']
  LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION master_internal.validate_verified_event(), master_internal.protect_verified_source_event() FROM %I',role_name);
    END IF;
  END LOOP;
END;
$$;
