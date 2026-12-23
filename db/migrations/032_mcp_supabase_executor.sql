-- Real service infrastructure, disabled by default. Earlier migrations remain immutable.
ALTER TABLE master_internal.integration_connections
  DROP CONSTRAINT integration_connections_responsibility_scope_mode_check,
  ADD CONSTRAINT integration_connections_responsibility_scope_mode_check
    CHECK (responsibility_scope_mode IN ('DESABILITADA','SIMULACAO','HOMOLOGADA'));

ALTER TABLE master_internal.mcp_service_control
  ADD COLUMN real_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN quota_blocked boolean NOT NULL DEFAULT false,
  ADD COLUMN last_dispatch timestamptz,
  ADD COLUMN claimed_dispatch timestamptz,
  ADD COLUMN quota_dispatch timestamptz,
  ADD COLUMN quota_checked_at timestamptz,
  ADD COLUMN quota_invocations bigint,
  ADD COLUMN quota_egress_bytes bigint,
  ADD COLUMN quota_logs_bytes bigint,
  ADD CHECK (NOT (simulation_enabled AND real_enabled)),
  ADD CHECK (NOT real_enabled OR (approved_by IS NOT NULL AND interval_seconds=120));

-- One compact counter per UTC day; no per-invocation payload or log.
CREATE TABLE master_internal.mcp_dispatch_days (
  connection_id uuid NOT NULL REFERENCES master_internal.integration_connections(id),
  day date NOT NULL,
  count integer NOT NULL CHECK (count BETWEEN 1 AND 720),
  PRIMARY KEY(connection_id,day)
);
ALTER TABLE master_internal.mcp_dispatch_days ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON master_internal.mcp_dispatch_days FROM PUBLIC,master_app,master_mcp_runtime,master_identity_runtime,master_mcp_service;

-- Separate existing reservations by mode. The private shared implementation
-- continues to own all idempotency and fencing rules.
ALTER FUNCTION master_automation.reserve_run(uuid,timestamptz,int) RENAME TO reserve_run_core;
REVOKE ALL ON FUNCTION master_automation.reserve_run_core(uuid,timestamptz,int) FROM PUBLIC,master_mcp_service,master_app,master_mcp_runtime,master_identity_runtime;



CREATE OR REPLACE FUNCTION master_automation.source_allowed(target uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM master_internal.integration_connections c
   JOIN master_internal.mcp_service_control s ON s.connection_id=c.id
   JOIN master_internal.special_access a ON a.profile_id=s.approved_by AND a.access_kind='TECHNICAL_OWNER' AND a.revoked_at IS NULL
   JOIN public.profiles p ON p.id=a.profile_id AND p.active AND p.status='ATIVO' AND p.role='ADMIN'
   WHERE c.id=target AND c.company_id='210917' AND c.provider='BOTCONVERSA' AND c.authorization_mode='SOMENTE_LEITURA'
     AND c.enabled AND c.connection_status='OPERACIONAL'
     AND c.source_approved_by=s.approved_by AND c.source_approved_at IS NOT NULL AND c.responsibility_scope_valid_from IS NOT NULL
     AND ((s.simulation_enabled AND c.responsibility_scope_mode='SIMULACAO') OR (s.real_enabled AND NOT s.quota_blocked AND c.responsibility_scope_mode='HOMOLOGADA')))
$$;

CREATE OR REPLACE FUNCTION master_automation.invalidate_control() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF (OLD.enabled,OLD.connection_status,OLD.responsibility_scope_mode,OLD.source_approved_at,OLD.source_approved_by)
     IS DISTINCT FROM (NEW.enabled,NEW.connection_status,NEW.responsibility_scope_mode,NEW.source_approved_at,NEW.source_approved_by) THEN
    UPDATE master_internal.mcp_service_control SET simulation_enabled=false,real_enabled=false,generation=gen_random_uuid(),approved_by=NULL,approved_at=NULL
      WHERE connection_id=NEW.id AND (simulation_enabled OR real_enabled);
    IF FOUND THEN
      UPDATE master_internal.commercial_sync_runs SET status='PARCIAL',finished_at=clock_timestamp()
        WHERE connection_id=NEW.id AND service_generation IS NOT NULL AND status='EXECUTANDO';
      UPDATE master_internal.mcp_credentials SET status='REAUTENTICACAO',ciphertext=NULL,expires_at=NULL,refresh_id=NULL,refresh_until=NULL
        WHERE connection_id=NEW.id;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION master_automation.revoke_approver() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE approver uuid; target uuid;
BEGIN
  IF TG_TABLE_NAME='profiles' THEN approver:=NEW.id;
  ELSE approver:=OLD.profile_id; END IF;
  IF EXISTS (SELECT FROM master_internal.mcp_service_control s WHERE s.approved_by=approver AND (s.simulation_enabled OR s.real_enabled))
    AND NOT EXISTS (SELECT FROM master_internal.special_access a JOIN public.profiles p ON p.id=a.profile_id WHERE a.profile_id=approver AND a.access_kind='TECHNICAL_OWNER' AND a.revoked_at IS NULL AND p.active AND p.status='ATIVO' AND p.role='ADMIN') THEN
    LOCK TABLE master_leads.commercial_leads IN SHARE ROW EXCLUSIVE MODE;
    FOR target IN SELECT s.connection_id FROM master_internal.mcp_service_control s WHERE s.approved_by=approver AND (s.simulation_enabled OR s.real_enabled) LOOP
      PERFORM 1 FROM master_internal.integration_connections WHERE id=target FOR UPDATE;
      PERFORM master_automation.disable_source(target,'SEGURANCA');
    END LOOP;
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION master_internal.reset_responsibility_scope_validity()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NEW.responsibility_scope_mode NOT IN ('SIMULACAO','HOMOLOGADA') OR NOT NEW.enabled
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
      AND c.authorization_mode='SOMENTE_LEITURA' AND (c.responsibility_scope_mode='SIMULACAO' OR (c.responsibility_scope_mode='HOMOLOGADA' AND c.source_approved_by=actor AND c.connection_status IN ('AGUARDANDO_HOMOLOGACAO','OPERACIONAL')))
      AND c.source_approved_at IS NOT NULL
    FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Estratégia de vinculação ainda não habilitada.' USING ERRCODE='55000';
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
            AND (l.commercial_scope_mapping_id IS NULL OR ((c.responsibility_scope_mode='SIMULACAO' OR (c.responsibility_scope_mode='HOMOLOGADA' AND master_automation.source_allowed(c.id))) AND c.responsibility_scope_valid_from<=l.last_observed_at AND m.id=l.commercial_scope_mapping_id AND m.exclusive_confirmed_at<=l.last_observed_at))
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
        AND (l.commercial_scope_mapping_id IS NULL OR ((c.responsibility_scope_mode='SIMULACAO' OR (c.responsibility_scope_mode='HOMOLOGADA' AND master_automation.source_allowed(c.id))) AND c.responsibility_scope_valid_from<=l.last_observed_at AND m.id=l.commercial_scope_mapping_id AND m.exclusive_confirmed_at<=l.last_observed_at))
    )
  ORDER BY l.captured_at DESC, l.id
$$;

CREATE OR REPLACE FUNCTION master_automation.diagnostics() RETURNS TABLE(
  service_enabled boolean,interval_seconds int,last_started timestamptz,last_finished timestamptz,last_status text,last_success timestamptz,heartbeat text,
  observations int,failures int,pages int,discarded int,duration_ms int,max_latency_ms int,known_total int,fresh_total int,expired_total int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((s.simulation_enabled OR s.real_enabled) AND master_automation.source_allowed(c.id),false),coalesce(s.interval_seconds,120),r.started_at,r.finished_at,r.status,
   (SELECT max(rr.finished_at) FROM master_internal.commercial_sync_runs rr WHERE rr.connection_id=c.id AND rr.service_generation IS NOT NULL AND rr.status IN ('CONCLUIDA','PARCIAL') AND rr.observations>0),
   CASE WHEN r.started_at IS NULL THEN 'SEM_REGISTRO' WHEN r.started_at<statement_timestamp()-make_interval(secs=>3*coalesce(s.interval_seconds,120)) THEN 'ATRASADA' ELSE 'RECENTE' END,
   coalesce(r.observations,0),coalesce(r.failures,0),coalesce(r.pages,0),coalesce(r.discarded,0),
   CASE WHEN r.finished_at IS NOT NULL THEN greatest(0,least(2147483647,extract(epoch FROM r.finished_at-r.started_at)*1000))::int END,r.max_latency_ms,
   coverage.known,coverage.fresh,coverage.known-coverage.fresh
 FROM master_internal.integration_connections c LEFT JOIN master_internal.mcp_service_control s ON s.connection_id=c.id
 LEFT JOIN LATERAL(SELECT * FROM master_internal.commercial_sync_runs q WHERE q.connection_id=c.id AND q.service_generation IS NOT NULL ORDER BY q.started_at DESC,q.id DESC LIMIT 1) r ON true
 CROSS JOIN LATERAL (
   SELECT count(*)::int AS known,
     count(*) FILTER (
       WHERE l.information_status='CONFIRMADA'
         AND l.commercial_scope_confirmed_at=l.last_observed_at
         AND l.last_observed_at BETWEEN statement_timestamp()-interval '5 minutes' AND statement_timestamp()
         AND c.enabled AND c.connection_status='OPERACIONAL' AND c.source_approved_at IS NOT NULL
         AND EXISTS (
           SELECT FROM master_internal.integration_user_mappings m
           JOIN public.profiles p ON p.id=m.profile_id
           WHERE m.connection_id=c.id AND m.profile_id=l.responsible_user_id
             AND m.ended_at IS NULL AND m.suspended_at IS NULL AND m.linked_at<=l.last_observed_at
             AND p.active AND p.status='ATIVO' AND p.role IN ('ADMIN','VENDEDOR')
             AND (l.commercial_scope_mapping_id IS NULL OR (
               (c.responsibility_scope_mode='SIMULACAO' OR (c.responsibility_scope_mode='HOMOLOGADA' AND master_automation.source_allowed(c.id))) AND c.responsibility_scope_valid_from<=l.last_observed_at
               AND m.id=l.commercial_scope_mapping_id AND m.exclusive_confirmed_at<=l.last_observed_at
             ))
         )
     )::int AS fresh
   FROM master_leads.commercial_leads l
   WHERE l.connection_id=c.id AND l.case_status='ABERTO'
     AND l.responsibility IN ('SUPERVISAO','VENDEDOR')
 ) coverage
 WHERE c.company_id='210917' AND c.provider='BOTCONVERSA' AND master_internal.current_special_access()='TECHNICAL_OWNER'
$$;

CREATE OR REPLACE FUNCTION master_automation.apply_owner_observation(target uuid,observation_id uuid,contact text,observed timestamptz,external_manager text,open_case boolean,contact_name text,confirmed_outside boolean) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  conn uuid; valid_from timestamptz; run_start timestamptz;
  lead master_leads.commercial_leads%ROWTYPE; last_history master_leads.verified_commercial_history%ROWTYPE;
  mapped record; previous record; mapping_present boolean; previous_verified boolean; previous_scope boolean;
  current_valid boolean; outside_scope boolean; current_kind text; next_kind text;
  snap_name text; snap_segment text; snap_services text[]; snap_date date;
  existing_count int; recorded timestamptz; actions text[]:='{}'; action text; event_id uuid; before_id uuid; after_id uuid;
BEGIN
  IF observation_id IS NULL OR contact IS NULL OR contact !~ '^[1-9][0-9]{0,15}$' OR contact::numeric>9007199254740991
    OR (external_manager IS NOT NULL AND (external_manager !~ '^[1-9][0-9]{0,15}$' OR external_manager::numeric>9007199254740991))
    OR observed IS NULL OR NOT isfinite(observed) OR open_case IS NULL OR confirmed_outside IS NULL
    OR (contact_name IS NOT NULL AND (btrim(contact_name)='' OR length(contact_name)>160)) THEN RETURN 'NAO_ELEGIVEL'; END IF;
  LOCK TABLE public.profiles IN ROW EXCLUSIVE MODE;
  LOCK TABLE master_leads.commercial_leads IN SHARE ROW EXCLUSIVE MODE;
  -- A legacy test reservation has no service generation. It is reachable only
  -- by the database owner; the service wrapper below always requires fencing.
  SELECT c.id,c.responsibility_scope_valid_from,r.started_at INTO conn,valid_from,run_start
    FROM master_internal.integration_connections c JOIN master_internal.commercial_sync_runs r ON r.connection_id=c.id
    WHERE r.id=target AND c.company_id='210917' AND c.provider='BOTCONVERSA' AND c.authorization_mode='SOMENTE_LEITURA'
      AND c.enabled AND c.connection_status='OPERACIONAL' AND c.source_approved_at IS NOT NULL AND c.source_approved_by IS NOT NULL
      AND (c.responsibility_scope_mode='SIMULACAO' OR (c.responsibility_scope_mode='HOMOLOGADA' AND r.service_generation IS NOT NULL AND master_automation.source_allowed(c.id))) AND r.status='EXECUTANDO' AND r.expires_at>clock_timestamp()
      AND r.started_at>=c.responsibility_scope_valid_from AND observed>=date_trunc('milliseconds',c.responsibility_scope_valid_from)
    FOR SHARE OF c,r;
  IF NOT FOUND THEN RETURN 'NAO_ELEGIVEL'; END IF;
  IF EXISTS(SELECT FROM master_internal.commercial_sync_runs WHERE id=target AND service_generation IS NOT NULL) THEN
    IF master_automation.valid_run(target,true) IS NULL OR observed<date_trunc('milliseconds',run_start) THEN RETURN 'NAO_ELEGIVEL'; END IF;
  END IF;
  recorded:=clock_timestamp();
  IF observed>recorded OR observed<recorded-interval '5 minutes' THEN RETURN 'DESATUALIZADA'; END IF;
  SELECT m.id AS mapping_id,m.profile_id AS id,p.name,CASE WHEN p.role='VENDEDOR' THEN 'VENDEDOR' ELSE 'SUPERVISAO' END AS kind,
    (m.ended_at IS NULL AND m.suspended_at IS NULL AND m.linked_at<=observed AND m.exclusive_confirmed_at<=observed AND p.active AND p.status='ATIVO' AND p.role IN ('ADMIN','VENDEDOR')) AS eligible
    INTO mapped FROM master_internal.integration_user_mappings m JOIN public.profiles p ON p.id=m.profile_id
    WHERE m.connection_id=conn AND m.external_responsible_id=external_manager AND m.ended_at IS NULL FOR SHARE OF m,p;
  mapping_present:=FOUND;
  current_valid:=coalesce(mapping_present AND mapped.eligible AND NOT confirmed_outside AND open_case,false);
  outside_scope:=confirmed_outside AND NOT mapping_present AND external_manager IS NOT NULL;
  SELECT count(*) INTO existing_count FROM master_leads.commercial_leads WHERE connection_id=conn AND external_contact_id=contact;
  IF existing_count>1 THEN
    UPDATE master_leads.commercial_leads SET information_status='DESATUALIZADA' WHERE connection_id=conn AND external_contact_id=contact AND case_status='ABERTO' AND responsibility IN ('SUPERVISAO','VENDEDOR') AND (last_observed_at IS NULL OR last_observed_at<=observed);
    RETURN 'MULTIPLAS_DEMANDAS';
  END IF;
  IF existing_count=0 THEN
    IF NOT current_valid THEN RETURN 'FORA_DA_FILA'; END IF;
    INSERT INTO master_leads.commercial_leads(connection_id,company_id,demand_key,external_contact_id,captured_at) VALUES(conn,'210917','mcp-subscriber:'||contact,contact,observed);
  END IF;
  SELECT * INTO lead FROM master_leads.commercial_leads WHERE connection_id=conn AND external_contact_id=contact FOR UPDATE;
  IF EXISTS(SELECT FROM master_leads.lead_events WHERE lead_id=lead.id AND event_key LIKE observation_id::text||':%') THEN RETURN 'REPETIDA'; END IF;
  IF observed<lead.captured_at OR (lead.last_observed_at IS NOT NULL AND observed<=lead.last_observed_at) THEN RETURN 'DESATUALIZADA'; END IF;
  SELECT m.id AS mapping_id,m.linked_at,m.exclusive_confirmed_at,p.id,p.name,CASE WHEN p.role='VENDEDOR' THEN 'VENDEDOR' ELSE 'SUPERVISAO' END AS kind INTO previous
    FROM master_internal.integration_user_mappings m JOIN public.profiles p ON p.id=m.profile_id
    WHERE m.connection_id=conn AND p.id=lead.responsible_user_id AND m.ended_at IS NULL AND m.suspended_at IS NULL AND m.linked_at<=observed
      AND p.active AND p.status='ATIVO' AND p.role IN ('ADMIN','VENDEDOR') FOR SHARE OF m,p;
  previous_verified:=coalesce(FOUND AND lead.case_status='ABERTO' AND lead.information_status='CONFIRMADA' AND lead.last_observed_at=lead.commercial_scope_confirmed_at AND previous.linked_at<=lead.last_observed_at AND lead.last_observed_at>=valid_from AND (lead.commercial_scope_mapping_id IS NULL OR (previous.mapping_id=lead.commercial_scope_mapping_id AND previous.exclusive_confirmed_at<=lead.last_observed_at)),false);
  previous_scope:=coalesce(previous_verified AND lead.last_observed_at>=observed-interval '5 minutes',false);
  SELECT * INTO last_history FROM master_leads.verified_commercial_history WHERE lead_id=lead.id ORDER BY observed_at DESC,id DESC LIMIT 1;
  IF current_valid THEN
    current_kind:=mapped.kind;
    snap_name:=coalesce(contact_name,CASE WHEN previous_verified THEN lead.display_name ELSE last_history.display_name END);
    snap_segment:=CASE WHEN previous_verified THEN lead.segment ELSE last_history.segment END;
    snap_services:=coalesce(CASE WHEN previous_verified THEN lead.services ELSE last_history.services END,'{}');
    snap_date:=CASE WHEN previous_verified THEN lead.event_date ELSE last_history.event_date END;
  ELSE
    current_kind:=CASE WHEN outside_scope THEN 'OUTRO_SETOR' ELSE 'DESCONHECIDO' END;
    snap_name:=lead.display_name; snap_segment:=lead.segment; snap_services:=lead.services; snap_date:=lead.event_date;
  END IF;
  UPDATE master_leads.commercial_leads SET case_status=CASE WHEN open_case THEN 'ABERTO' ELSE 'ENCERRADO' END, responsibility=current_kind,
    responsible_user_id=CASE WHEN current_valid THEN mapped.id ELSE NULL END,information_status='CONFIRMADA',last_observed_at=observed,
    display_name=snap_name,segment=snap_segment,services=snap_services,event_date=snap_date WHERE id=lead.id;
  IF current_valid THEN
    UPDATE master_leads.commercial_leads SET commercial_scope_confirmed_at=last_observed_at,commercial_scope_mapping_id=mapped.mapping_id WHERE id=lead.id;
    IF last_history.id IS NULL THEN actions:=array_append(actions,'CAPTADO'); END IF;
    IF lead.case_status='ENCERRADO' AND last_history.event_type='ENCERRADO' THEN actions:=array_append(actions,'REABERTO'); END IF;
    IF NOT previous_scope OR previous.id IS DISTINCT FROM mapped.id THEN
      next_kind:=CASE WHEN NOT previous_scope THEN 'ATRIBUICAO_CONFIRMADA' WHEN mapped.kind='VENDEDOR' THEN CASE WHEN previous.kind='VENDEDOR' THEN 'REDISTRIBUIDO' ELSE 'DISTRIBUIDO' END WHEN previous.kind='VENDEDOR' THEN 'RETORNO_SUPERVISAO' ELSE 'ATRIBUICAO_CONFIRMADA' END;
      actions:=array_append(actions,next_kind);
    END IF;
  ELSIF previous_scope AND last_history.id IS NOT NULL AND (outside_scope OR (mapping_present AND coalesce(mapped.eligible,false) AND NOT confirmed_outside AND NOT open_case)) THEN
    actions:=array_append(actions,CASE WHEN outside_scope THEN 'ENCAMINHADO_OUTRO_SETOR' ELSE 'ENCERRADO' END);
  END IF;
  FOREACH action IN ARRAY actions LOOP
    before_id:=CASE WHEN action IN ('CAPTADO','REABERTO') OR NOT previous_scope THEN NULL ELSE previous.id END;
    after_id:=CASE WHEN current_valid AND action<>'CAPTADO' THEN mapped.id ELSE NULL END;
    INSERT INTO master_leads.lead_events(lead_id,source,event_key,event_type,observed_at,previous_responsible_id,next_responsible_id)
      VALUES(lead.id,CASE WHEN action='CAPTADO' THEN 'CAPTACAO' ELSE 'OBSERVACAO' END,observation_id::text||':'||action,action,observed,before_id,after_id) RETURNING id INTO event_id;
    INSERT INTO master_leads.verified_commercial_history(lead_id,source_event_id,connection_id,company_id,display_name,segment,services,event_date,source,event_type,observed_at,previous_responsible_id,next_responsible_id,scope_verified_at,recorded_at,scope_mapping_id,previous_name,next_name,previous_kind,next_kind)
      VALUES(lead.id,event_id,conn,'210917',snap_name,snap_segment,snap_services,snap_date,CASE WHEN action='CAPTADO' THEN 'CAPTACAO' ELSE 'OBSERVACAO' END,action,observed,before_id,after_id,
        CASE WHEN current_valid THEN observed ELSE lead.commercial_scope_confirmed_at END,recorded,CASE WHEN current_valid THEN mapped.mapping_id ELSE lead.commercial_scope_mapping_id END,
        CASE WHEN before_id IS NOT NULL THEN previous.name END,CASE WHEN after_id IS NOT NULL THEN mapped.name END,CASE WHEN before_id IS NOT NULL THEN previous.kind END,CASE WHEN after_id IS NOT NULL THEN mapped.kind END);
  END LOOP;
  RETURN CASE WHEN current_valid THEN 'COMERCIAL_CONFIRMADA' ELSE 'FORA_DA_FILA' END;
END $$;

-- The real mode is prepared and activated only by a current technical owner.
-- Preparation permits explicit mapping; it does not enable service or network.
CREATE FUNCTION master_automation.prepare_real(target uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=public.master_user();
BEGIN
  LOCK TABLE public.profiles IN SHARE ROW EXCLUSIVE MODE;
  PERFORM 1 FROM public.sessions s WHERE s.user_id=actor AND s.token_hash=nullif(current_setting('app.session_token_hash',true),'') AND s.expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND OR master_internal.current_special_access() IS DISTINCT FROM 'TECHNICAL_OWNER' THEN RAISE EXCEPTION 'Acesso não autorizado.' USING ERRCODE='42501'; END IF;
  UPDATE master_internal.integration_connections SET responsibility_scope_mode='HOMOLOGADA',
    source_approved_at=clock_timestamp(),source_approved_by=actor,connection_status='AGUARDANDO_HOMOLOGACAO'
    WHERE id=target AND company_id='210917' AND provider='BOTCONVERSA' AND authorization_mode='SOMENTE_LEITURA'
      AND NOT enabled AND connection_status<>'DESABILITADA_SEGURANCA';
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO master_internal.integration_audit_log(connection_id,actor_id,action) VALUES(target,actor,'CONFIGURACAO_ALTERADA');
  RETURN true;
END $$;

CREATE FUNCTION master_automation.approve_real(target uuid,sealed jsonb,expires_seconds int) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=public.master_user(); prepared_at timestamptz;
BEGIN
  LOCK TABLE public.profiles IN SHARE ROW EXCLUSIVE MODE;
  PERFORM 1 FROM public.sessions s WHERE s.user_id=actor AND s.token_hash=nullif(current_setting('app.session_token_hash',true),'') AND s.expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND OR master_internal.current_special_access() IS DISTINCT FROM 'TECHNICAL_OWNER' THEN RAISE EXCEPTION 'Acesso não autorizado.' USING ERRCODE='42501'; END IF;
  IF sealed IS NULL OR jsonb_typeof(sealed)<>'object' OR octet_length(sealed::text)>70000 OR expires_seconds IS NULL OR expires_seconds NOT BETWEEN 120 AND 900 THEN RETURN false; END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(sealed))<>4 OR NOT (sealed ?& ARRAY['keyId','iv','tag','data'])
    OR (SELECT bool_or(jsonb_typeof(e.value)<>'string') FROM jsonb_each(sealed) e)
    OR sealed->>'keyId' !~ '^[A-Za-z0-9_-]{1,64}$' OR sealed->>'iv' !~ '^[A-Za-z0-9_-]{16}$'
    OR sealed->>'tag' !~ '^[A-Za-z0-9_-]{22}$' OR sealed->>'data' !~ '^[A-Za-z0-9_-]+$' OR length(sealed->>'data')>65536 THEN RETURN false; END IF;
  SELECT c.source_approved_at INTO prepared_at FROM master_internal.integration_connections c
    WHERE c.id=target AND c.company_id='210917' AND c.provider='BOTCONVERSA' AND c.authorization_mode='SOMENTE_LEITURA'
      AND NOT c.enabled AND c.connection_status='AGUARDANDO_HOMOLOGACAO' AND c.responsibility_scope_mode='HOMOLOGADA'
      AND c.source_approved_by=actor FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF NOT EXISTS(SELECT FROM master_internal.integration_user_mappings m JOIN public.profiles p ON p.id=m.profile_id
    WHERE m.connection_id=target AND m.ended_at IS NULL AND m.suspended_at IS NULL
      AND m.exclusive_confirmed_at>=prepared_at AND m.exclusive_confirmed_by=actor
      AND p.active AND p.status='ATIVO' AND p.role='ADMIN') THEN RETURN false; END IF;
  IF EXISTS(SELECT FROM master_internal.integration_user_mappings m WHERE m.connection_id=target
      AND m.ended_at IS NULL AND m.suspended_at IS NULL AND m.exclusive_confirmed_at IS NOT NULL
      AND (m.exclusive_confirmed_at<prepared_at OR m.exclusive_confirmed_by IS DISTINCT FROM actor)) THEN RETURN false; END IF;
  UPDATE master_internal.integration_connections SET enabled=true,connection_status='OPERACIONAL'
    WHERE id=target;
  INSERT INTO master_internal.mcp_credentials(connection_id,status,ciphertext,expires_at)
    VALUES(target,'AUTORIZADA',sealed,clock_timestamp()+make_interval(secs=>expires_seconds))
    ON CONFLICT(connection_id) DO UPDATE SET status='AUTORIZADA',ciphertext=excluded.ciphertext,expires_at=excluded.expires_at,refresh_id=NULL,refresh_until=NULL;
  INSERT INTO master_internal.mcp_service_control(connection_id,simulation_enabled,real_enabled,approved_by,approved_at,interval_seconds)
    VALUES(target,false,true,actor,clock_timestamp(),120)
    ON CONFLICT(connection_id) DO UPDATE SET simulation_enabled=false,real_enabled=true,approved_by=actor,approved_at=clock_timestamp(),
      generation=gen_random_uuid(),interval_seconds=120,quota_blocked=false,last_dispatch=NULL,claimed_dispatch=NULL,quota_dispatch=NULL,
      quota_checked_at=NULL,quota_invocations=NULL,quota_egress_bytes=NULL,quota_logs_bytes=NULL;
  INSERT INTO master_internal.integration_audit_log(connection_id,actor_id,action) VALUES(target,actor,'CONFIGURACAO_ALTERADA');
  RETURN true;
END $$;

CREATE FUNCTION master_automation.reserve_run(target uuid,slot timestamptz,lease_ms int)
RETURNS TABLE(result text,run_id uuid,expires_at timestamptz,known_after uuid,manager_after uuid,discovery_pages jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM 1 FROM master_internal.integration_connections WHERE id=target FOR UPDATE;
  PERFORM 1 FROM master_internal.mcp_service_control s WHERE s.connection_id=target AND s.simulation_enabled AND NOT s.real_enabled FOR UPDATE;
  IF NOT FOUND THEN RETURN QUERY SELECT 'BLOQUEADA',NULL::uuid,NULL::timestamptz,NULL::uuid,NULL::uuid,NULL::jsonb; RETURN; END IF;
  RETURN QUERY SELECT * FROM master_automation.reserve_run_core(target,slot,lease_ms);
END $$;

-- Only the trusted local Cron owner can allocate outbound requests. Neither
-- service login nor application users can allocate new slots or schedule jobs.
CREATE FUNCTION master_automation.allocate_dispatch(target uuid,slot timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE slot_day date; ctl master_internal.mcp_service_control%ROWTYPE;
BEGIN
  IF target IS NULL OR slot IS NULL OR NOT isfinite(slot) OR mod(extract(epoch FROM slot),120)<>0
    OR slot>clock_timestamp() OR slot<clock_timestamp()-interval '120 seconds' THEN RETURN false; END IF;
  PERFORM 1 FROM master_internal.integration_connections WHERE id=target FOR UPDATE;
  SELECT * INTO ctl FROM master_internal.mcp_service_control WHERE connection_id=target FOR UPDATE;
  IF NOT FOUND OR NOT ctl.real_enabled OR ctl.quota_blocked OR NOT master_automation.source_allowed(target) OR ctl.last_dispatch>=slot THEN RETURN false; END IF;
  IF pg_database_size(current_database())>=350000000 THEN
    UPDATE master_internal.mcp_service_control SET quota_blocked=true WHERE connection_id=target; RETURN false;
  END IF;
  slot_day:=(slot AT TIME ZONE 'UTC')::date;
  DELETE FROM master_internal.mcp_dispatch_days WHERE connection_id=target AND day<slot_day-31;
  IF (SELECT coalesce(sum(count),0) FROM master_internal.mcp_dispatch_days WHERE connection_id=target AND day>=slot_day-31)>=23040 THEN RETURN false; END IF;
  INSERT INTO master_internal.mcp_dispatch_days(connection_id,day,count) VALUES(target,slot_day,1)
    ON CONFLICT(connection_id,day) DO UPDATE SET count=mcp_dispatch_days.count+1 WHERE mcp_dispatch_days.count<720;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE master_internal.mcp_service_control SET last_dispatch=slot,claimed_dispatch=NULL,quota_dispatch=NULL WHERE connection_id=target;
  RETURN true;
END $$;

CREATE FUNCTION master_automation.claim_dispatch(target uuid,slot timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM 1 FROM master_internal.integration_connections WHERE id=target FOR SHARE;
  UPDATE master_internal.mcp_service_control SET claimed_dispatch=slot
    WHERE connection_id=target AND real_enabled AND NOT quota_blocked AND last_dispatch=slot
      AND claimed_dispatch IS NULL AND slot BETWEEN clock_timestamp()-interval '120 seconds' AND clock_timestamp()
      AND master_automation.source_allowed(target);
  RETURN FOUND;
END $$;

-- Meter failures and threshold crossings latch the circuit open. Local database
-- size is checked independently. No integration traffic or stale confirmation is
-- renewed when a meter cannot be validated.
CREATE FUNCTION master_automation.record_quota(target uuid,slot timestamptz,invocations bigint,egress bigint,logs bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE allowed boolean;
BEGIN
  LOCK TABLE public.profiles IN ROW EXCLUSIVE MODE;
  LOCK TABLE master_leads.commercial_leads IN SHARE ROW EXCLUSIVE MODE;
  PERFORM 1 FROM master_internal.integration_connections WHERE id=target FOR SHARE;
  allowed:=coalesce(invocations BETWEEN 0 AND 349999 AND egress BETWEEN 0 AND 3499999999 AND logs BETWEEN 0 AND 699999999 AND pg_database_size(current_database())<350000000,false);
  UPDATE master_internal.mcp_service_control SET quota_blocked=NOT allowed,quota_dispatch=CASE WHEN allowed THEN slot END,
    quota_checked_at=clock_timestamp(),quota_invocations=invocations,quota_egress_bytes=egress,quota_logs_bytes=logs
    WHERE connection_id=target AND real_enabled AND NOT quota_blocked AND claimed_dispatch=slot
      AND last_dispatch=slot AND quota_dispatch IS NULL AND slot BETWEEN clock_timestamp()-interval '120 seconds' AND clock_timestamp()
      AND master_automation.source_allowed(target);
  IF NOT FOUND THEN RETURN false; END IF;
  IF NOT allowed THEN
    UPDATE master_leads.commercial_leads SET information_status='DESATUALIZADA',commercial_scope_confirmed_at=NULL,commercial_scope_mapping_id=NULL
      WHERE connection_id=target AND information_status='CONFIRMADA';
  END IF;
  RETURN allowed;
END $$;

CREATE FUNCTION master_automation.reserve_real_run(target uuid,slot timestamptz,lease_ms int)
RETURNS TABLE(result text,run_id uuid,expires_at timestamptz,known_after uuid,manager_after uuid,discovery_pages jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM 1 FROM master_internal.integration_connections WHERE id=target FOR UPDATE;
  PERFORM 1 FROM master_internal.mcp_service_control s WHERE s.connection_id=target AND s.real_enabled AND NOT s.quota_blocked
    AND s.last_dispatch=slot AND s.claimed_dispatch=slot AND s.quota_dispatch=slot
    AND slot BETWEEN clock_timestamp()-interval '120 seconds' AND clock_timestamp() FOR UPDATE;
  IF NOT FOUND THEN RETURN QUERY SELECT 'BLOQUEADA',NULL::uuid,NULL::timestamptz,NULL::uuid,NULL::uuid,NULL::jsonb; RETURN; END IF;
  RETURN QUERY SELECT * FROM master_automation.reserve_run_core(target,slot,lease_ms);
END $$;

REVOKE ALL ON FUNCTION master_automation.prepare_real(uuid),master_automation.approve_real(uuid,jsonb,int),
 master_automation.reserve_run(uuid,timestamptz,int),master_automation.allocate_dispatch(uuid,timestamptz),master_automation.claim_dispatch(uuid,timestamptz),
 master_automation.record_quota(uuid,timestamptz,bigint,bigint,bigint),master_automation.reserve_real_run(uuid,timestamptz,int)
 FROM PUBLIC,master_app,master_mcp_service,master_mcp_runtime,master_identity_runtime;
GRANT EXECUTE ON FUNCTION master_automation.prepare_real(uuid),master_automation.approve_real(uuid,jsonb,int) TO master_app;
GRANT EXECUTE ON FUNCTION master_automation.reserve_run(uuid,timestamptz,int),master_automation.claim_dispatch(uuid,timestamptz),
 master_automation.record_quota(uuid,timestamptz,bigint,bigint,bigint),master_automation.reserve_real_run(uuid,timestamptz,int) TO master_mcp_service;
DO $$ DECLARE role_name text; BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS(SELECT FROM pg_catalog.pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON master_internal.mcp_dispatch_days FROM %I',role_name);
      EXECUTE format('REVOKE ALL ON FUNCTION master_automation.reserve_run_core(uuid,timestamptz,int),master_automation.prepare_real(uuid),master_automation.approve_real(uuid,jsonb,int),master_automation.reserve_run(uuid,timestamptz,int),master_automation.allocate_dispatch(uuid,timestamptz),master_automation.claim_dispatch(uuid,timestamptz),master_automation.record_quota(uuid,timestamptz,bigint,bigint,bigint),master_automation.reserve_real_run(uuid,timestamptz,int) FROM %I',role_name);
    END IF;
  END LOOP;
END $$;


-- Owner-only projection, no credentials, identifiers or raw usage responses.
CREATE FUNCTION master_automation.real_state() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN master_internal.current_special_access() IS DISTINCT FROM 'TECHNICAL_OWNER' THEN 'BLOQUEADA'
 ELSE coalesce((SELECT CASE WHEN s.real_enabled AND s.quota_blocked THEN 'COTA_BLOQUEADA'
    WHEN s.real_enabled AND master_automation.source_allowed(c.id) THEN 'AUTORIZADA'
    WHEN c.responsibility_scope_mode='HOMOLOGADA' THEN 'PREPARADA' ELSE 'BLOQUEADA' END
  FROM master_internal.integration_connections c LEFT JOIN master_internal.mcp_service_control s ON s.connection_id=c.id
  WHERE c.company_id='210917' AND c.provider='BOTCONVERSA'),'BLOQUEADA') END
$$;
REVOKE ALL ON FUNCTION master_automation.real_state() FROM PUBLIC,master_mcp_service,master_mcp_runtime,master_identity_runtime;
GRANT EXECUTE ON FUNCTION master_automation.real_state() TO master_app;
DO $$ DECLARE role_name text; BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION master_automation.real_state() FROM %I',role_name);
    END IF;
  END LOOP;
END $$;
