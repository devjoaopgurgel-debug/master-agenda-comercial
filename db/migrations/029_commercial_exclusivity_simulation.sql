-- Phase 20.4: explicit, revocable commercial exclusivity. Existing mappings
-- retain their independent-evidence semantics and receive no implicit approval.
ALTER TABLE master_internal.integration_connections
  ADD COLUMN responsibility_scope_mode text NOT NULL DEFAULT 'DESABILITADA'
    CHECK (responsibility_scope_mode IN ('DESABILITADA','SIMULACAO')),
  ADD COLUMN responsibility_scope_valid_from timestamptz;

ALTER TABLE master_internal.integration_user_mappings
  ADD COLUMN exclusive_confirmed_at timestamptz,
  ADD COLUMN exclusive_confirmed_by uuid REFERENCES public.profiles(id),
  ADD COLUMN suspended_at timestamptz,
  ADD COLUMN suspended_by uuid REFERENCES public.profiles(id),
  ADD CHECK ((exclusive_confirmed_at IS NULL)=(exclusive_confirmed_by IS NULL)),
  ADD CHECK ((suspended_at IS NULL)=(suspended_by IS NULL)),
  ADD CHECK (exclusive_confirmed_at IS NULL OR exclusive_confirmed_at>=linked_at),
  ADD CHECK (suspended_at IS NULL OR suspended_at>=linked_at);

ALTER TABLE master_leads.commercial_leads
  ADD COLUMN commercial_scope_mapping_id uuid
    REFERENCES master_internal.integration_user_mappings(id),
  ADD CHECK (commercial_scope_mapping_id IS NULL OR commercial_scope_confirmed_at IS NOT NULL);

ALTER TABLE master_leads.verified_commercial_history
  ADD COLUMN scope_mapping_id uuid REFERENCES master_internal.integration_user_mappings(id);

-- Keep the audit trail on the existing integration log and retain its target.
ALTER TABLE master_internal.integration_audit_log
  ADD COLUMN mapping_id uuid REFERENCES master_internal.integration_user_mappings(id);
ALTER TABLE master_internal.integration_audit_log
  DROP CONSTRAINT integration_audit_log_action_check;
ALTER TABLE master_internal.integration_audit_log
  ADD CHECK (action IN ('CONFIGURACAO_ALTERADA','FONTE_APROVADA','FONTE_DESABILITADA',
    'MAPEAMENTO_CRIADO','MAPEAMENTO_ENCERRADO','MAPEAMENTO_EXCLUSIVIDADE_CONFIRMADA','MAPEAMENTO_SUSPENSO'));

-- Terminal suspension avoids reactivating stale observations. A renewed
-- administrative decision requires ending the old link and making a new one.
CREATE FUNCTION master_internal.manage_commercial_mapping(
  operation text, target uuid, external_id text, internal_id uuid, confirm_exclusive boolean
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  actor uuid := public.master_user();
  source uuid;
  item master_internal.integration_user_mappings%ROWTYPE;
  now_at timestamptz;
BEGIN
  IF master_internal.current_special_access() IS DISTINCT FROM 'TECHNICAL_OWNER' THEN
    RAISE EXCEPTION 'Acesso não autorizado.' USING ERRCODE='42501';
  END IF;
  LOCK TABLE public.profiles IN SHARE ROW EXCLUSIVE MODE;
  PERFORM 1 FROM public.profiles p JOIN public.sessions s ON s.user_id=p.id
    WHERE p.id=actor AND p.active AND p.status='ATIVO' AND p.role='ADMIN'
      AND s.token_hash=nullif(current_setting('app.session_token_hash',true),'')
      AND s.expires_at>clock_timestamp() FOR SHARE OF p,s;
  IF NOT FOUND OR master_internal.current_special_access() IS DISTINCT FROM 'TECHNICAL_OWNER' THEN
    RAISE EXCEPTION 'Acesso não autorizado.' USING ERRCODE='42501';
  END IF;
  SELECT c.id INTO source FROM master_internal.integration_connections c
    WHERE c.company_id='210917' AND c.provider='BOTCONVERSA'
      AND c.authorization_mode='SOMENTE_LEITURA' AND c.responsibility_scope_mode='SIMULACAO'
      AND c.source_approved_at IS NOT NULL
    FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Estratégia de vinculação ainda não habilitada para simulação.' USING ERRCODE='55000';
  END IF;
  IF operation='CRIAR' THEN
    IF target IS NOT NULL OR confirm_exclusive IS DISTINCT FROM true
       OR external_id IS NULL OR external_id !~ '^[1-9][0-9]{0,15}$'
       OR internal_id IS NULL THEN
      RAISE EXCEPTION 'Confirmação ou identidade inválida.' USING ERRCODE='22023';
    END IF;
    PERFORM 1 FROM public.profiles p
      WHERE p.id=internal_id AND p.active AND p.status='ATIVO'
        AND (p.role='VENDEDOR' OR (p.role='ADMIN' AND EXISTS (
          SELECT 1 FROM master_internal.special_access a WHERE a.profile_id=p.id
          AND a.access_kind='LEAD_SUPERVISOR' AND a.revoked_at IS NULL)))
      FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Perfil incompatível ou inativo.' USING ERRCODE='22023';
    END IF;
    now_at:=clock_timestamp();
    INSERT INTO master_internal.integration_user_mappings
      (connection_id,external_responsible_id,profile_id,linked_by,linked_at,exclusive_confirmed_at,exclusive_confirmed_by)
      VALUES(source,external_id,internal_id,actor,now_at,now_at,actor) RETURNING * INTO item;
    INSERT INTO master_internal.integration_audit_log(connection_id,actor_id,action,mapping_id)
      VALUES(source,actor,'MAPEAMENTO_CRIADO',item.id),
            (source,actor,'MAPEAMENTO_EXCLUSIVIDADE_CONFIRMADA',item.id);
  ELSIF operation IN ('CONFIRMAR','SUSPENDER','ENCERRAR') THEN
    SELECT * INTO item FROM master_internal.integration_user_mappings m
      WHERE m.connection_id=source AND m.id=target AND m.ended_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Vínculo não disponível.' USING ERRCODE='P0002';
    END IF;
    now_at:=clock_timestamp();
    IF operation='CONFIRMAR' THEN
      IF confirm_exclusive IS DISTINCT FROM true OR item.suspended_at IS NOT NULL
         OR item.exclusive_confirmed_at IS NOT NULL
         OR item.external_responsible_id IS DISTINCT FROM external_id
         OR item.external_responsible_id !~ '^[1-9][0-9]{0,15}$' THEN
        RAISE EXCEPTION 'Confirmação inválida.' USING ERRCODE='22023';
      END IF;
      PERFORM 1 FROM public.profiles p WHERE p.id=item.profile_id AND p.active AND p.status='ATIVO'
        AND (p.role='VENDEDOR' OR (p.role='ADMIN' AND EXISTS (
          SELECT 1 FROM master_internal.special_access a WHERE a.profile_id=p.id
          AND a.access_kind='LEAD_SUPERVISOR' AND a.revoked_at IS NULL))) FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Perfil incompatível ou inativo.' USING ERRCODE='22023'; END IF;
      UPDATE master_internal.integration_user_mappings SET exclusive_confirmed_at=now_at,exclusive_confirmed_by=actor WHERE id=item.id;
      INSERT INTO master_internal.integration_audit_log(connection_id,actor_id,action,mapping_id)
        VALUES(source,actor,'MAPEAMENTO_EXCLUSIVIDADE_CONFIRMADA',item.id);
    ELSIF operation='SUSPENDER' THEN
      IF item.suspended_at IS NOT NULL THEN RETURN item.id; END IF;
      UPDATE master_internal.integration_user_mappings SET suspended_at=now_at,suspended_by=actor WHERE id=item.id;
      INSERT INTO master_internal.integration_audit_log(connection_id,actor_id,action,mapping_id)
        VALUES(source,actor,'MAPEAMENTO_SUSPENSO',item.id);
    ELSE
      UPDATE master_internal.integration_user_mappings SET ended_at=now_at WHERE id=item.id;
      INSERT INTO master_internal.integration_audit_log(connection_id,actor_id,action,mapping_id)
        VALUES(source,actor,'MAPEAMENTO_ENCERRADO',item.id);
    END IF;
  ELSE
    RAISE EXCEPTION 'Operação inválida.' USING ERRCODE='22023';
  END IF;
  RETURN item.id;
END;
$$;
REVOKE ALL ON FUNCTION master_internal.manage_commercial_mapping(text,uuid,text,uuid,boolean)
  FROM PUBLIC,master_identity_runtime,master_mcp_runtime;
GRANT EXECUTE ON FUNCTION master_internal.manage_commercial_mapping(text,uuid,text,uuid,boolean) TO master_app;

-- Technical read projection augments the existing one without exposing tables.
CREATE FUNCTION master_internal.commercial_mapping_directory(page_offset integer)
RETURNS TABLE (
  id uuid, profile_id uuid, display_name text, external_id text, company_id text,
  classification text, active boolean, updated_at timestamptz,
  exclusive_confirmed_at timestamptz, suspended_at timestamptz, ended_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT d.id,d.profile_id,d.display_name,d.external_id,d.company_id,d.classification,
    d.active AND m.suspended_at IS NULL,
    greatest(d.updated_at,m.exclusive_confirmed_at,m.suspended_at),
    m.exclusive_confirmed_at,m.suspended_at,m.ended_at
  FROM master_internal.technical_user_mappings(page_offset) d
  JOIN master_internal.integration_user_mappings m ON m.id=d.id
  ORDER BY greatest(d.updated_at,m.exclusive_confirmed_at,m.suspended_at) DESC,d.id
$$;
REVOKE ALL ON FUNCTION master_internal.commercial_mapping_directory(integer)
  FROM PUBLIC,master_identity_runtime,master_mcp_runtime;
GRANT EXECUTE ON FUNCTION master_internal.commercial_mapping_directory(integer) TO master_app;

-- Only technical counters/cursors and a time-bounded reservation. Never store
-- a provider response, contact ID or commercial content in the run ledger.
CREATE TABLE master_internal.commercial_sync_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES master_internal.integration_connections(id),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  finished_at timestamptz,
  status text NOT NULL CHECK (status IN ('EXECUTANDO','CONCLUIDA','PARCIAL','FALHA','EXPIRADA')),
  known_after uuid,
  manager_after uuid,
  discovery_pages jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(discovery_pages)='object'),
  observations integer NOT NULL DEFAULT 0 CHECK (observations>=0),
  failures integer NOT NULL DEFAULT 0 CHECK (failures>=0),
  discarded integer NOT NULL DEFAULT 0 CHECK (discarded>=0),
  pages integer NOT NULL DEFAULT 0 CHECK (pages>=0),
  CHECK ((status='EXECUTANDO')=(finished_at IS NULL))
);
CREATE UNIQUE INDEX commercial_sync_single_run ON master_internal.commercial_sync_runs(connection_id)
  WHERE status='EXECUTANDO';
CREATE INDEX commercial_sync_run_history ON master_internal.commercial_sync_runs(connection_id,started_at DESC,id);
ALTER TABLE master_internal.commercial_sync_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON master_internal.commercial_sync_runs FROM PUBLIC,master_app,master_identity_runtime,master_mcp_runtime;

CREATE FUNCTION master_internal.commercial_sync_summary()
RETURNS TABLE(status text,started_at timestamptz,finished_at timestamptz,observations integer,failures integer,discarded integer,pages integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT r.status,r.started_at,r.finished_at,r.observations,r.failures,r.discarded,r.pages
  FROM master_internal.commercial_sync_runs r JOIN master_internal.integration_connections c ON c.id=r.connection_id
  WHERE c.company_id='210917' AND c.provider='BOTCONVERSA'
    AND master_internal.current_special_access()='TECHNICAL_OWNER'
  ORDER BY r.started_at DESC,r.id DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION master_internal.commercial_sync_summary()
  FROM PUBLIC,master_identity_runtime,master_mcp_runtime;
GRANT EXECUTE ON FUNCTION master_internal.commercial_sync_summary() TO master_app;

DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON master_internal.commercial_sync_runs FROM %I',role_name);
      EXECUTE format('REVOKE ALL ON FUNCTION master_internal.manage_commercial_mapping(text,uuid,text,uuid,boolean),master_internal.commercial_mapping_directory(integer),master_internal.commercial_sync_summary() FROM %I',role_name);
    END IF;
  END LOOP;
END;
$$;
CREATE OR REPLACE FUNCTION master_internal.lead_active_commercial_scope(target uuid)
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
            AND m.ended_at IS NULL AND m.suspended_at IS NULL
            AND m.linked_at <= l.last_observed_at
            AND (l.commercial_scope_mapping_id IS NULL OR (c.responsibility_scope_mode='SIMULACAO' AND c.responsibility_scope_valid_from<=l.last_observed_at AND m.id=l.commercial_scope_mapping_id AND m.exclusive_confirmed_at<=l.last_observed_at))
        )
    ) IS TRUE;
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
        AND m.ended_at IS NULL AND m.suspended_at IS NULL AND m.linked_at <= l.last_observed_at
        AND (l.commercial_scope_mapping_id IS NULL OR (c.responsibility_scope_mode='SIMULACAO' AND c.responsibility_scope_valid_from<=l.last_observed_at AND m.id=l.commercial_scope_mapping_id AND m.exclusive_confirmed_at<=l.last_observed_at))
    )
  ORDER BY l.captured_at DESC, l.id
$$;



CREATE OR REPLACE FUNCTION master_internal.lead_commercial_parties()
RETURNS TABLE (
  connection_id uuid, profile_id uuid, name text, kind text,
  linked_at timestamptz, ended_at timestamptz, active boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.connection_id, p.id, p.name,
    CASE WHEN p.role = 'VENDEDOR' THEN 'VENDEDOR' ELSE 'SUPERVISAO' END,
    m.linked_at, m.ended_at,
    p.active AND p.status = 'ATIVO' AND m.ended_at IS NULL AND m.suspended_at IS NULL
      AND (p.role = 'VENDEDOR' OR a.revoked_at IS NULL)
  FROM master_internal.integration_user_mappings m
  JOIN public.profiles p ON p.id = m.profile_id
  LEFT JOIN master_internal.special_access a ON a.profile_id = p.id AND a.access_kind = 'LEAD_SUPERVISOR'
  WHERE master_internal.current_special_access() IN ('TECHNICAL_OWNER', 'LEAD_SUPERVISOR')
    AND master_internal.lead_source_allowed(m.connection_id)
    AND (p.role = 'VENDEDOR' OR a.profile_id IS NOT NULL)
$$;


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
  LOCK TABLE public.profiles IN SHARE ROW EXCLUSIVE MODE;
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
      AND m.ended_at IS NULL AND m.suspended_at IS NULL AND m.linked_at <= item.last_observed_at
      AND (item.commercial_scope_mapping_id IS NULL OR (m.id=item.commercial_scope_mapping_id AND m.exclusive_confirmed_at<=item.last_observed_at)) FOR SHARE;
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
    actor_user_id,scope_verified_at,recorded_at,scope_mapping_id,previous_name,next_name,actor_name,previous_kind,next_kind
  ) VALUES (
    item.id,event_id,item.connection_id,item.company_id,item.display_name,item.segment,item.services,item.event_date,
    'CLASSIFICACAO_LOCAL',operation,recorded,recorded,actor,actor,actor,
    item.commercial_scope_confirmed_at,recorded,item.commercial_scope_mapping_id,actor_name,actor_name,actor_name,'SUPERVISAO','SUPERVISAO'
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

  IF OLD.commercial_scope_confirmed_at IS NOT NULL
    AND NEW.commercial_scope_mapping_id IS DISTINCT FROM OLD.commercial_scope_mapping_id THEN
    NEW.commercial_scope_confirmed_at := NULL;
  END IF;
  IF NEW.commercial_scope_confirmed_at IS NULL THEN
    NEW.commercial_scope_mapping_id := NULL;
  END IF;
  RETURN NEW;
END;
$$;





-- A pause, approval change or new rehearsal requires fresh observations.
CREATE FUNCTION master_internal.reset_responsibility_scope_validity()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NEW.responsibility_scope_mode<>'SIMULACAO' OR NOT NEW.enabled
    OR NEW.connection_status<>'OPERACIONAL' OR NEW.source_approved_at IS NULL THEN
    NEW.responsibility_scope_valid_from:=NULL;
  ELSIF TG_OP='INSERT' THEN NEW.responsibility_scope_valid_from:=clock_timestamp();
  ELSIF (NEW.responsibility_scope_mode,NEW.enabled,NEW.connection_status,NEW.source_approved_at,NEW.source_approved_by)
    IS DISTINCT FROM (OLD.responsibility_scope_mode,OLD.enabled,OLD.connection_status,OLD.source_approved_at,OLD.source_approved_by) THEN
    NEW.responsibility_scope_valid_from:=clock_timestamp();
  ELSE
    NEW.responsibility_scope_valid_from:=OLD.responsibility_scope_valid_from;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER reset_responsibility_scope_validity BEFORE INSERT OR UPDATE
ON master_internal.integration_connections FOR EACH ROW
EXECUTE FUNCTION master_internal.reset_responsibility_scope_validity();
REVOKE ALL ON FUNCTION master_internal.reset_responsibility_scope_validity() FROM PUBLIC,master_app,master_identity_runtime,master_mcp_runtime;

-- A historical proof reference has to match its source and the period in
-- which the exclusivity confirmation was actually valid.
CREATE FUNCTION master_internal.validate_history_scope_mapping()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NEW.scope_mapping_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM master_internal.integration_user_mappings m
    WHERE m.id=NEW.scope_mapping_id AND m.connection_id=NEW.connection_id
      AND m.exclusive_confirmed_at<=NEW.scope_verified_at
      AND (m.ended_at IS NULL OR m.ended_at>NEW.scope_verified_at)
      AND (m.suspended_at IS NULL OR m.suspended_at>NEW.scope_verified_at)
      AND (coalesce(NEW.next_responsible_id,NEW.previous_responsible_id) IS NULL
        OR m.profile_id=coalesce(NEW.next_responsible_id,NEW.previous_responsible_id))
  ) THEN
    RAISE EXCEPTION 'Prova de vinculação comercial incompatível.' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER validate_history_scope_mapping BEFORE INSERT ON master_leads.verified_commercial_history
FOR EACH ROW EXECUTE FUNCTION master_internal.validate_history_scope_mapping();
REVOKE ALL ON FUNCTION master_internal.validate_history_scope_mapping() FROM PUBLIC,master_app,master_identity_runtime,master_mcp_runtime;
CREATE OR REPLACE FUNCTION master_internal.technical_user_mappings(page_offset integer)
RETURNS TABLE (
  id uuid, profile_id uuid, display_name text, external_id text, company_id text,
  classification text, active boolean, updated_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.id, p.id, p.name, m.external_responsible_id, c.company_id,
    CASE WHEN p.active AND p.status = 'ATIVO' AND a.access_kind = 'LEAD_SUPERVISOR' THEN 'SUPERVISAO'
         WHEN p.active AND p.status = 'ATIVO' AND p.role = 'VENDEDOR' THEN 'VENDEDOR'
         ELSE 'FORA_OPERACAO' END,
    m.ended_at IS NULL AND m.suspended_at IS NULL, greatest(m.ended_at,m.linked_at,m.suspended_at,m.exclusive_confirmed_at)
  FROM master_internal.integration_user_mappings m
  JOIN master_internal.integration_connections c ON c.id = m.connection_id
  JOIN public.profiles p ON p.id = m.profile_id
  LEFT JOIN master_internal.special_access a ON a.profile_id = p.id AND a.revoked_at IS NULL
  WHERE master_internal.current_special_access() = 'TECHNICAL_OWNER'
    AND c.provider = 'BOTCONVERSA' AND c.company_id = '210917'
    AND page_offset BETWEEN 0 AND 149985
  ORDER BY greatest(m.ended_at,m.linked_at,m.suspended_at,m.exclusive_confirmed_at) DESC, m.id
  LIMIT 16 OFFSET greatest(0, least(page_offset, 149985))
$$;
