-- 030: ADMIN derives commercial supervision from a live session. The unique
-- technical identity is independent. Legacy grants and mapping/event rows
-- are retained; no external integration is enabled.
CREATE UNIQUE INDEX special_access_single_technical_owner
  ON master_internal.special_access(access_kind) WHERE access_kind='TECHNICAL_OWNER';

CREATE OR REPLACE FUNCTION master_internal.current_special_access()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN owner_access.profile_id IS NOT NULL THEN 'TECHNICAL_OWNER' ELSE 'LEAD_SUPERVISOR' END
  FROM public.profiles p
  JOIN public.sessions s ON s.user_id=p.id
    AND s.token_hash=nullif(current_setting('app.session_token_hash',true),'')
    AND s.expires_at>statement_timestamp()
  LEFT JOIN master_internal.special_access owner_access ON owner_access.profile_id=p.id
    AND owner_access.access_kind='TECHNICAL_OWNER' AND owner_access.revoked_at IS NULL
  WHERE p.id=public.master_user() AND p.role='ADMIN' AND p.active AND p.status='ATIVO'
$$;

CREATE OR REPLACE FUNCTION master_internal.is_protected_identity(target_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT master_internal.is_technical_identity(target_id)
$$;

-- Clear only observations that previously had an ineligible supervisor. An
-- active legacy supervisor (including Georgiana) retains every existing link
-- and valid observation. Historical snapshots and linkage evidence are untouched.
UPDATE master_leads.commercial_leads l
SET commercial_scope_confirmed_at=NULL, information_status='DESATUALIZADA'
FROM public.profiles p
WHERE l.responsible_user_id=p.id AND l.responsibility='SUPERVISAO'
  AND l.commercial_scope_confirmed_at IS NOT NULL AND p.role='ADMIN'
  AND NOT EXISTS (SELECT 1 FROM master_internal.special_access a
    WHERE a.profile_id=p.id AND a.access_kind='LEAD_SUPERVISOR' AND a.revoked_at IS NULL);

-- Role/status changes invalidate the session and the live proof, including
-- when a former administrator later returns to the team. No history is edited.
CREATE FUNCTION master_internal.invalidate_lead_identity_scope()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, pg_temp AS $$
BEGIN
  DELETE FROM public.sessions WHERE user_id=NEW.id;
  UPDATE master_leads.commercial_leads SET commercial_scope_confirmed_at=NULL, information_status='DESATUALIZADA'
    WHERE responsible_user_id=NEW.id AND commercial_scope_confirmed_at IS NOT NULL;
  RETURN NEW;
END;
$$;
CREATE TRIGGER invalidate_lead_identity_scope AFTER UPDATE OF role, active, status ON public.profiles
FOR EACH ROW WHEN ((OLD.role,OLD.active,OLD.status) IS DISTINCT FROM (NEW.role,NEW.active,NEW.status))
EXECUTE FUNCTION master_internal.invalidate_lead_identity_scope();
REVOKE ALL ON FUNCTION master_internal.invalidate_lead_identity_scope()
FROM PUBLIC, master_app, master_identity_runtime, master_mcp_runtime;
DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION master_internal.invalidate_lead_identity_scope() FROM %I',role_name);
    END IF;
  END LOOP;
END;
$$;

-- Technical directory reports actual roles. A derived ADMIN has no separate
-- date of grant. The directory itself still requires the owner session.
CREATE OR REPLACE FUNCTION master_internal.technical_access_directory()
RETURNS TABLE (display_name text, access_kind text, granted_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.name, CASE WHEN a.profile_id IS NOT NULL THEN 'TECHNICAL_OWNER' ELSE 'ADMIN' END, a.granted_at
  FROM public.profiles p
  LEFT JOIN master_internal.special_access a ON a.profile_id=p.id
    AND a.access_kind='TECHNICAL_OWNER' AND a.revoked_at IS NULL
  WHERE master_internal.current_special_access()='TECHNICAL_OWNER'
    AND p.active AND p.status='ATIVO' AND p.role='ADMIN'
  ORDER BY CASE WHEN a.profile_id IS NOT NULL THEN 0 ELSE 1 END, p.name, p.id
$$;

CREATE OR REPLACE FUNCTION master_internal.manage_commercial_mapping(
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
        AND p.role IN ('ADMIN','VENDEDOR')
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
        AND p.role IN ('ADMIN','VENDEDOR') FOR SHARE;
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
  FROM master_internal.integration_user_mappings m
  JOIN public.profiles p ON p.id = m.profile_id
  WHERE master_internal.current_special_access() IN ('TECHNICAL_OWNER', 'LEAD_SUPERVISOR')
    AND master_internal.lead_source_allowed(m.connection_id)
    AND p.role IN ('ADMIN','VENDEDOR')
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
  IF COALESCE(master_internal.current_special_access(), '') NOT IN ('TECHNICAL_OWNER','LEAD_SUPERVISOR') THEN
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
  IF COALESCE(master_internal.current_special_access(), '') NOT IN ('TECHNICAL_OWNER','LEAD_SUPERVISOR') THEN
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

CREATE OR REPLACE FUNCTION master_internal.technical_user_mappings(page_offset integer)
RETURNS TABLE (
  id uuid, profile_id uuid, display_name text, external_id text, company_id text,
  classification text, active boolean, updated_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.id, p.id, p.name, m.external_responsible_id, c.company_id,
    CASE WHEN p.active AND p.status = 'ATIVO' AND p.role = 'ADMIN' THEN 'SUPERVISAO'
         WHEN p.active AND p.status = 'ATIVO' AND p.role = 'VENDEDOR' THEN 'VENDEDOR'
         ELSE 'FORA_OPERACAO' END,
    m.ended_at IS NULL AND m.suspended_at IS NULL, greatest(m.ended_at,m.linked_at,m.suspended_at,m.exclusive_confirmed_at)
  FROM master_internal.integration_user_mappings m
  JOIN master_internal.integration_connections c ON c.id = m.connection_id
  JOIN public.profiles p ON p.id = m.profile_id
  WHERE master_internal.current_special_access() = 'TECHNICAL_OWNER'
    AND c.provider = 'BOTCONVERSA' AND c.company_id = '210917'
    AND page_offset BETWEEN 0 AND 149985
  ORDER BY greatest(m.ended_at,m.linked_at,m.suspended_at,m.exclusive_confirmed_at) DESC, m.id
  LIMIT 16 OFFSET greatest(0, least(page_offset, 149985))
$$;
