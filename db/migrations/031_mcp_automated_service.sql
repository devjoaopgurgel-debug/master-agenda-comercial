-- Phase 22: a separate privilege identity, with no login/password or external
-- mode provisioned. All mutations go through narrowly scoped functions.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname='master_mcp_service') THEN
    CREATE ROLE master_mcp_service NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname='master_mcp_service' AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit)) THEN
    RAISE EXCEPTION 'Papel de serviço preexistente incompatível.';
  END IF;
END $$;
CREATE SCHEMA master_automation;
REVOKE ALL ON SCHEMA master_automation FROM PUBLIC;
GRANT USAGE ON SCHEMA master_automation TO master_mcp_service, master_app;

CREATE TABLE master_internal.mcp_service_control (
  connection_id uuid PRIMARY KEY REFERENCES master_internal.integration_connections(id),
  generation uuid NOT NULL DEFAULT gen_random_uuid(),
  simulation_enabled boolean NOT NULL DEFAULT false,
  approved_by uuid REFERENCES public.profiles(id),
  approved_at timestamptz,
  interval_seconds int NOT NULL DEFAULT 60 CHECK (interval_seconds BETWEEN 60 AND 300),
  CHECK ((approved_by IS NULL)=(approved_at IS NULL)),
  CHECK (NOT simulation_enabled OR approved_by IS NOT NULL)
);
CREATE TABLE master_internal.mcp_service_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES master_internal.integration_connections(id),
  event text NOT NULL CHECK(event IN ('SIMULACAO_APROVADA','RENOVADA','REAUTENTICACAO','SEGURANCA','PAUSA','DESCONECTADA','PREPARADA')),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE master_internal.mcp_service_control ENABLE ROW LEVEL SECURITY;
ALTER TABLE master_internal.mcp_service_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON master_internal.mcp_service_control,master_internal.mcp_service_events FROM PUBLIC,master_app,master_identity_runtime,master_mcp_runtime,master_mcp_service;

ALTER TABLE master_internal.mcp_credentials ADD COLUMN generation uuid NOT NULL DEFAULT gen_random_uuid();
CREATE FUNCTION master_automation.rotate_generation() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF (NEW.ciphertext,NEW.status,NEW.expires_at) IS DISTINCT FROM (OLD.ciphertext,OLD.status,OLD.expires_at) THEN
    NEW.generation:=gen_random_uuid();
  ELSE NEW.generation:=OLD.generation; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER mcp_credential_generation BEFORE UPDATE ON master_internal.mcp_credentials
FOR EACH ROW EXECUTE FUNCTION master_automation.rotate_generation();

ALTER TABLE master_internal.commercial_sync_runs
  ADD COLUMN service_generation uuid,
  ADD COLUMN scheduled_slot timestamptz,
  ADD COLUMN credential_generation uuid,
  ADD COLUMN max_latency_ms integer CHECK(max_latency_ms BETWEEN 0 AND 55000),
  ADD CHECK ((service_generation IS NULL)=(scheduled_slot IS NULL));
CREATE UNIQUE INDEX mcp_service_slot ON master_internal.commercial_sync_runs(connection_id,service_generation,scheduled_slot)
  WHERE service_generation IS NOT NULL;

-- Private predicate: approval belongs to the current live technical identity,
-- independent of any personal session during runs. Only SIMULACAO exists.
CREATE FUNCTION master_automation.source_allowed(target uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM master_internal.integration_connections c
   JOIN master_internal.mcp_service_control s ON s.connection_id=c.id
   JOIN master_internal.special_access a ON a.profile_id=s.approved_by AND a.access_kind='TECHNICAL_OWNER' AND a.revoked_at IS NULL
   JOIN public.profiles p ON p.id=a.profile_id AND p.active AND p.status='ATIVO' AND p.role='ADMIN'
   WHERE c.id=target AND c.company_id='210917' AND c.provider='BOTCONVERSA' AND c.authorization_mode='SOMENTE_LEITURA'
     AND c.enabled AND c.connection_status='OPERACIONAL' AND c.responsibility_scope_mode='SIMULACAO'
     AND c.source_approved_by=s.approved_by AND c.source_approved_at IS NOT NULL AND c.responsibility_scope_valid_from IS NOT NULL
     AND s.simulation_enabled)
$$;

-- A change to the underlying source fences all old reservations, even if it
-- becomes active again outside the worker. Legacy/local fixtures remain intact.
CREATE FUNCTION master_automation.invalidate_control() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF (OLD.enabled,OLD.connection_status,OLD.responsibility_scope_mode,OLD.source_approved_at,OLD.source_approved_by)
     IS DISTINCT FROM (NEW.enabled,NEW.connection_status,NEW.responsibility_scope_mode,NEW.source_approved_at,NEW.source_approved_by) THEN
    UPDATE master_internal.mcp_service_control SET simulation_enabled=false,generation=gen_random_uuid(),approved_by=NULL,approved_at=NULL
      WHERE connection_id=NEW.id AND simulation_enabled;
    IF FOUND THEN
      UPDATE master_internal.commercial_sync_runs SET status='PARCIAL',finished_at=clock_timestamp()
        WHERE connection_id=NEW.id AND service_generation IS NOT NULL AND status='EXECUTANDO';
      UPDATE master_internal.mcp_credentials SET status='REAUTENTICACAO',ciphertext=NULL,expires_at=NULL,refresh_id=NULL,refresh_until=NULL
        WHERE connection_id=NEW.id;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER mcp_service_source_changed AFTER UPDATE ON master_internal.integration_connections
FOR EACH ROW EXECUTE FUNCTION master_automation.invalidate_control();

CREATE FUNCTION master_automation.approve_simulation(target uuid,interval_seconds int DEFAULT 60) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=public.master_user();
BEGIN
  LOCK TABLE public.profiles IN SHARE ROW EXCLUSIVE MODE;
  PERFORM 1 FROM public.sessions s WHERE s.user_id=actor AND s.token_hash=nullif(current_setting('app.session_token_hash',true),'') AND s.expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND OR master_internal.current_special_access() IS DISTINCT FROM 'TECHNICAL_OWNER' THEN RAISE EXCEPTION 'Acesso não autorizado.' USING ERRCODE='42501'; END IF;
  IF interval_seconds IS NULL OR interval_seconds NOT BETWEEN 60 AND 300 THEN RAISE EXCEPTION 'Intervalo inválido.' USING ERRCODE='22023'; END IF;
  PERFORM 1 FROM master_internal.integration_connections c WHERE c.id=target AND c.company_id='210917' AND c.provider='BOTCONVERSA'
    AND c.enabled AND c.connection_status='OPERACIONAL' AND c.responsibility_scope_mode='SIMULACAO' AND c.source_approved_by=actor FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM master_internal.mcp_credentials k WHERE k.connection_id=target AND k.status='AUTORIZADA' AND k.refresh_id IS NULL AND k.expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO master_internal.mcp_service_control(connection_id,simulation_enabled,approved_by,approved_at,interval_seconds)
    VALUES(target,true,actor,clock_timestamp(),interval_seconds)
    ON CONFLICT(connection_id) DO UPDATE SET simulation_enabled=true,generation=gen_random_uuid(),approved_by=excluded.approved_by,approved_at=excluded.approved_at,interval_seconds=excluded.interval_seconds
    WHERE NOT mcp_service_control.simulation_enabled;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO master_internal.mcp_service_events(connection_id,event) VALUES(target,'SIMULACAO_APROVADA');
  INSERT INTO master_internal.integration_audit_log(connection_id,actor_id,action)
    VALUES(target,actor,'CONFIGURACAO_ALTERADA');
  RETURN true;
END $$;

-- One shared lease plus a durable idempotency key per scheduled interval.
CREATE FUNCTION master_automation.reserve_run(target uuid,slot timestamptz,lease_ms int)
RETURNS TABLE(result text,run_id uuid,expires_at timestamptz,known_after uuid,manager_after uuid,discovery_pages jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ctl master_internal.mcp_service_control%ROWTYPE; prior master_internal.commercial_sync_runs%ROWTYPE; reserved master_internal.commercial_sync_runs%ROWTYPE;
BEGIN
  IF target IS NULL OR slot IS NULL OR NOT isfinite(slot) OR lease_ms IS NULL OR lease_ms NOT BETWEEN 1000 AND 55000 THEN RETURN QUERY SELECT 'BLOQUEADA',NULL::uuid,NULL::timestamptz,NULL::uuid,NULL::uuid,NULL::jsonb; RETURN; END IF;
  PERFORM 1 FROM master_internal.integration_connections c WHERE c.id=target AND c.company_id='210917' AND c.provider='BOTCONVERSA' FOR UPDATE;
  SELECT * INTO ctl FROM master_internal.mcp_service_control s WHERE s.connection_id=target FOR UPDATE;
  IF NOT FOUND OR NOT master_automation.source_allowed(target) THEN RETURN QUERY SELECT 'BLOQUEADA',NULL::uuid,NULL::timestamptz,NULL::uuid,NULL::uuid,NULL::jsonb; RETURN; END IF;
  IF slot>clock_timestamp() OR slot<clock_timestamp()-make_interval(secs=>2*ctl.interval_seconds)
    OR mod(extract(epoch FROM slot),ctl.interval_seconds)<>0 THEN RETURN QUERY SELECT 'ATRASADA',NULL::uuid,NULL::timestamptz,NULL::uuid,NULL::uuid,NULL::jsonb; RETURN; END IF;
  UPDATE master_internal.commercial_sync_runs r SET status='EXPIRADA',finished_at=clock_timestamp()
    WHERE r.connection_id=target AND r.status='EXECUTANDO' AND r.expires_at<=clock_timestamp();
  IF EXISTS(SELECT FROM master_internal.commercial_sync_runs r WHERE r.connection_id=target AND r.service_generation=ctl.generation AND r.scheduled_slot>=slot) THEN RETURN QUERY SELECT 'REPETIDA',NULL::uuid,NULL::timestamptz,NULL::uuid,NULL::uuid,NULL::jsonb; RETURN; END IF;
  IF EXISTS(SELECT FROM master_internal.commercial_sync_runs r WHERE r.connection_id=target AND r.status='EXECUTANDO') THEN RETURN QUERY SELECT 'OCUPADA',NULL::uuid,NULL::timestamptz,NULL::uuid,NULL::uuid,NULL::jsonb; RETURN; END IF;
  SELECT * INTO prior FROM master_internal.commercial_sync_runs r WHERE r.connection_id=target AND r.service_generation=ctl.generation ORDER BY r.started_at DESC,r.id DESC LIMIT 1;
  INSERT INTO master_internal.commercial_sync_runs(connection_id,expires_at,status,known_after,manager_after,discovery_pages,service_generation,scheduled_slot)
  VALUES(target,clock_timestamp()+make_interval(secs=>lease_ms/1000.0),'EXECUTANDO',prior.known_after,prior.manager_after,coalesce(prior.discovery_pages,'{}'),ctl.generation,slot) RETURNING * INTO reserved;
  RETURN QUERY SELECT 'RESERVADA',reserved.id,reserved.expires_at,reserved.known_after,reserved.manager_after,reserved.discovery_pages;
END $$;

-- All reads and writes are fenced by both the execution and credential
-- generations. The connection lock serializes source changes with writes.
CREATE FUNCTION master_automation.valid_run(target uuid,require_credential boolean) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE conn uuid; r master_internal.commercial_sync_runs%ROWTYPE; ctl master_internal.mcp_service_control%ROWTYPE;
BEGIN
  SELECT connection_id INTO conn FROM master_internal.commercial_sync_runs WHERE id=target;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM 1 FROM master_internal.integration_connections WHERE id=conn FOR SHARE;
  SELECT * INTO ctl FROM master_internal.mcp_service_control WHERE connection_id=conn FOR SHARE;
  SELECT * INTO r FROM master_internal.commercial_sync_runs WHERE id=target FOR UPDATE;
  IF r.status IS DISTINCT FROM 'EXECUTANDO' OR r.expires_at<=clock_timestamp() OR r.service_generation IS NULL OR r.service_generation IS DISTINCT FROM ctl.generation OR NOT master_automation.source_allowed(conn) THEN RETURN NULL; END IF;
  IF require_credential THEN
    PERFORM 1 FROM master_internal.mcp_credentials k WHERE k.connection_id=conn AND k.generation=r.credential_generation AND k.status='AUTORIZADA' AND k.refresh_id IS NULL AND k.expires_at>clock_timestamp() FOR SHARE;
    IF NOT FOUND THEN RETURN NULL; END IF;
  END IF;
  RETURN conn;
END $$;

CREATE FUNCTION master_automation.check_run(target uuid) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$ SELECT master_automation.valid_run(target,true) IS NOT NULL $$;

-- Only the owner or a fenced running service can stop a connection. The
-- service never has a command to enable a connection or set approvals.
CREATE FUNCTION master_automation.disable_source(target uuid,reason text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF reason IS NULL OR reason NOT IN ('SEGURANCA','REAUTENTICACAO','DESCONECTADA','PAUSA','PREPARADA') THEN RAISE EXCEPTION 'Transição inválida.' USING ERRCODE='22023'; END IF;
  UPDATE master_internal.integration_connections SET enabled=false,source_approved_at=NULL,source_approved_by=NULL,responsibility_scope_mode='DESABILITADA',connection_status=CASE reason WHEN 'SEGURANCA' THEN 'DESABILITADA_SEGURANCA' WHEN 'REAUTENTICACAO' THEN 'REAUTENTICACAO_NECESSARIA' WHEN 'DESCONECTADA' THEN 'DESCONECTADA' WHEN 'PREPARADA' THEN 'AGUARDANDO_HOMOLOGACAO' ELSE 'PAUSADA' END WHERE id=target;
  UPDATE master_leads.commercial_leads SET information_status='DESATUALIZADA',commercial_scope_confirmed_at=NULL,commercial_scope_mapping_id=NULL WHERE connection_id=target AND (commercial_scope_confirmed_at IS NOT NULL OR information_status='CONFIRMADA');
  UPDATE master_internal.commercial_sync_runs SET status='PARCIAL',finished_at=clock_timestamp() WHERE connection_id=target AND status='EXECUTANDO';
  DELETE FROM master_internal.mcp_oauth_attempts WHERE connection_id=target;
  UPDATE master_internal.mcp_credentials SET ciphertext=NULL,expires_at=NULL,refresh_id=NULL,refresh_until=NULL,status=CASE WHEN reason IN ('SEGURANCA','DESCONECTADA') THEN 'DESCONECTADA_LOCAL' ELSE 'REAUTENTICACAO' END WHERE connection_id=target;
  INSERT INTO master_internal.mcp_service_events(connection_id,event) VALUES(target,reason);
END $$;

-- Revoking the approving technical identity invalidates the running service
-- and its commercial confirmations in the same transaction. Mere logout
-- does not change the grant or require a connected person.
CREATE FUNCTION master_automation.revoke_approver() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE approver uuid; target uuid;
BEGIN
  IF TG_TABLE_NAME='profiles' THEN approver:=NEW.id;
  ELSE approver:=OLD.profile_id; END IF;
  IF EXISTS (SELECT FROM master_internal.mcp_service_control s WHERE s.approved_by=approver AND s.simulation_enabled)
    AND NOT EXISTS (SELECT FROM master_internal.special_access a JOIN public.profiles p ON p.id=a.profile_id WHERE a.profile_id=approver AND a.access_kind='TECHNICAL_OWNER' AND a.revoked_at IS NULL AND p.active AND p.status='ATIVO' AND p.role='ADMIN') THEN
    LOCK TABLE master_leads.commercial_leads IN SHARE ROW EXCLUSIVE MODE;
    FOR target IN SELECT s.connection_id FROM master_internal.mcp_service_control s WHERE s.approved_by=approver AND s.simulation_enabled LOOP
      PERFORM 1 FROM master_internal.integration_connections WHERE id=target FOR UPDATE;
      PERFORM master_automation.disable_source(target,'SEGURANCA');
    END LOOP;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER mcp_service_approver_profile AFTER UPDATE OF role,active,status ON public.profiles
FOR EACH ROW WHEN ((OLD.role,OLD.active,OLD.status) IS DISTINCT FROM (NEW.role,NEW.active,NEW.status)) EXECUTE FUNCTION master_automation.revoke_approver();
CREATE TRIGGER mcp_service_approver_access AFTER UPDATE OF revoked_at OR DELETE ON master_internal.special_access
FOR EACH ROW EXECUTE FUNCTION master_automation.revoke_approver();
CREATE FUNCTION master_automation.stop_service_run(target uuid,reason text,expected_credential uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE conn uuid;
BEGIN
  IF reason IS NULL OR reason NOT IN ('SEGURANCA','REAUTENTICACAO') THEN RETURN false; END IF;
  LOCK TABLE public.profiles IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE master_leads.commercial_leads IN SHARE ROW EXCLUSIVE MODE;
  SELECT connection_id INTO conn FROM master_internal.commercial_sync_runs WHERE id=target;
  PERFORM 1 FROM master_internal.integration_connections WHERE id=conn FOR UPDATE;
  IF master_automation.valid_run(target,false) IS NULL THEN RETURN false; END IF;
  IF (SELECT k.generation FROM master_internal.mcp_credentials k WHERE k.connection_id=conn FOR UPDATE) IS DISTINCT FROM expected_credential THEN RETURN false; END IF;
  PERFORM master_automation.disable_source(conn,reason); RETURN true;
END $$;
CREATE FUNCTION master_automation.owner_stop(target uuid,reason text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=public.master_user();
BEGIN
  LOCK TABLE public.profiles IN SHARE ROW EXCLUSIVE MODE;
  PERFORM 1 FROM public.sessions s WHERE s.user_id=actor AND s.token_hash=nullif(current_setting('app.session_token_hash',true),'') AND s.expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND OR master_internal.current_special_access() IS DISTINCT FROM 'TECHNICAL_OWNER' THEN RAISE EXCEPTION 'Acesso não autorizado.' USING ERRCODE='42501'; END IF;
  IF reason IS NULL OR reason NOT IN ('PAUSA','SEGURANCA','REAUTENTICACAO','DESCONECTADA') THEN RETURN false; END IF;
  LOCK TABLE master_leads.commercial_leads IN SHARE ROW EXCLUSIVE MODE;
  PERFORM 1 FROM master_internal.integration_connections WHERE id=target AND company_id='210917' AND provider='BOTCONVERSA' AND connection_status<>'DESABILITADA_SEGURANCA' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM master_automation.disable_source(target,reason);
  INSERT INTO master_internal.integration_audit_log(connection_id,actor_id,action) VALUES(target,actor,'FONTE_DESABILITADA'); RETURN true;
END $$;

-- Reservation is committed before leaving the database for a fictitious
-- refresh. Ambiguous/expired refresh reservations cannot be reused.
CREATE FUNCTION master_automation.take_credential(target uuid,margin_seconds int)
RETURNS TABLE(result text,ciphertext jsonb,refresh_id uuid,generation uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE conn uuid; k master_internal.mcp_credentials%ROWTYPE; reservation uuid;
BEGIN
  IF margin_seconds IS NULL OR margin_seconds NOT BETWEEN 60 AND 180 THEN RETURN QUERY SELECT 'BLOQUEADA',NULL::jsonb,NULL::uuid,NULL::uuid; RETURN; END IF;
  conn:=master_automation.valid_run(target,false);
  IF conn IS NULL THEN RETURN QUERY SELECT 'BLOQUEADA',NULL::jsonb,NULL::uuid,NULL::uuid; RETURN; END IF;
  SELECT * INTO k FROM master_internal.mcp_credentials WHERE connection_id=conn FOR UPDATE;
  IF EXISTS(SELECT FROM master_internal.commercial_sync_runs r WHERE r.id=target AND r.credential_generation IS NOT NULL AND r.credential_generation IS DISTINCT FROM k.generation) THEN RETURN QUERY SELECT 'BLOQUEADA',NULL::jsonb,NULL::uuid,NULL::uuid; RETURN; END IF;
  IF NOT FOUND OR k.status<>'AUTORIZADA' OR (k.refresh_id IS NOT NULL AND k.refresh_until<=clock_timestamp()) THEN RETURN QUERY SELECT 'REAUTENTICACAO',NULL::jsonb,NULL::uuid,k.generation; RETURN; END IF;
  IF k.refresh_id IS NOT NULL THEN RETURN QUERY SELECT 'OCUPADA',NULL::jsonb,NULL::uuid,NULL::uuid; RETURN; END IF;
  IF k.expires_at>clock_timestamp()+make_interval(secs=>margin_seconds) THEN
    UPDATE master_internal.commercial_sync_runs SET credential_generation=k.generation WHERE id=target;
    RETURN QUERY SELECT 'AUTORIZADA',k.ciphertext,NULL::uuid,k.generation; RETURN;
  END IF;
  reservation:=gen_random_uuid();
  UPDATE master_internal.mcp_credentials SET refresh_id=reservation,refresh_until=clock_timestamp()+interval '15 seconds' WHERE connection_id=conn;
  RETURN QUERY SELECT 'RENOVAR',k.ciphertext,reservation,k.generation;
END $$;

CREATE FUNCTION master_automation.finish_uncredentialed(target uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF master_automation.valid_run(target,false) IS NULL THEN RETURN false; END IF;
  UPDATE master_internal.commercial_sync_runs SET status='FALHA',failures=failures+1,finished_at=clock_timestamp() WHERE id=target AND credential_generation IS NULL;
  RETURN FOUND;
END $$;
CREATE FUNCTION master_automation.finish_refresh(target uuid,reservation uuid,prior_generation uuid,sealed jsonb,expires_seconds int) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE conn uuid; next_generation uuid;
BEGIN
  conn:=master_automation.valid_run(target,false);
  IF conn IS NULL OR reservation IS NULL OR prior_generation IS NULL OR sealed IS NULL OR jsonb_typeof(sealed)<>'object' OR octet_length(sealed::text)>70000 OR expires_seconds IS NULL OR expires_seconds NOT BETWEEN 1 AND 7776000 THEN RETURN false; END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(sealed))<>4 OR NOT (sealed ?& ARRAY['keyId','iv','tag','data'])
    OR (SELECT bool_or(jsonb_typeof(e.value)<>'string') FROM jsonb_each(sealed) e)
    OR sealed->>'keyId' !~ '^[A-Za-z0-9_-]{1,64}$' OR sealed->>'iv' !~ '^[A-Za-z0-9_-]{16}$'
    OR sealed->>'tag' !~ '^[A-Za-z0-9_-]{22}$' OR sealed->>'data' !~ '^[A-Za-z0-9_-]+$' OR length(sealed->>'data')>65536 THEN RETURN false; END IF;
  UPDATE master_internal.mcp_credentials k SET ciphertext=sealed,expires_at=clock_timestamp()+make_interval(secs=>expires_seconds),refresh_id=NULL,refresh_until=NULL
    WHERE k.connection_id=conn AND k.status='AUTORIZADA' AND k.refresh_id=reservation AND k.generation=prior_generation AND k.refresh_until>clock_timestamp() AND k.ciphertext<>sealed RETURNING k.generation INTO next_generation;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE master_internal.commercial_sync_runs SET credential_generation=next_generation WHERE id=target;
  INSERT INTO master_internal.mcp_service_events(connection_id,event) VALUES(conn,'RENOVADA'); RETURN true;
END $$;

CREATE FUNCTION master_automation.known_contacts(target uuid,after_id uuid,batch_limit int)
RETURNS TABLE(id uuid,external_contact_id varchar,fair_rank int,urgent_rank int,total int)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE conn uuid;
BEGIN
  conn:=master_automation.valid_run(target,true);
  IF conn IS NULL OR batch_limit IS NULL OR batch_limit NOT BETWEEN 1 AND 101 THEN RAISE EXCEPTION 'Rodada indisponível.' USING ERRCODE='55000'; END IF;
  RETURN QUERY WITH ranked AS (SELECT l.id,l.external_contact_id,
    row_number() OVER(ORDER BY CASE WHEN after_id IS NULL OR l.id>after_id THEN 0 ELSE 1 END,l.id)::int AS fair_rank,
    row_number() OVER(ORDER BY l.last_observed_at ASC NULLS FIRST,l.id)::int AS urgent_rank,count(*) OVER()::int AS total
    FROM master_leads.commercial_leads l WHERE l.connection_id=conn AND l.case_status='ABERTO' AND l.responsibility IN ('SUPERVISAO','VENDEDOR'))
  SELECT q.* FROM ranked q WHERE q.fair_rank<=batch_limit OR q.urgent_rank<=batch_limit;
END $$;
CREATE FUNCTION master_automation.eligible_managers(target uuid) RETURNS TABLE(id uuid,external_responsible_id varchar)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE conn uuid;
BEGIN
  conn:=master_automation.valid_run(target,true); IF conn IS NULL THEN RAISE EXCEPTION 'Rodada indisponível.' USING ERRCODE='55000'; END IF;
  RETURN QUERY SELECT m.id,m.external_responsible_id FROM master_internal.integration_user_mappings m JOIN public.profiles p ON p.id=m.profile_id
    WHERE m.connection_id=conn AND m.ended_at IS NULL AND m.suspended_at IS NULL AND m.exclusive_confirmed_at<=statement_timestamp() AND p.active AND p.status='ATIVO' AND p.role IN ('ADMIN','VENDEDOR') ORDER BY m.id LIMIT 201;
END $$;

CREATE FUNCTION master_automation.unavailable(target uuid,contact text,observed timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE conn uuid;
BEGIN
  LOCK TABLE public.profiles IN ROW EXCLUSIVE MODE;
  LOCK TABLE master_leads.commercial_leads IN SHARE ROW EXCLUSIVE MODE;
  conn:=master_automation.valid_run(target,true);
  IF conn IS NULL OR contact IS NULL OR contact !~ '^[1-9][0-9]{0,15}$' OR observed IS NULL OR observed>clock_timestamp() OR observed<clock_timestamp()-interval '5 minutes' OR observed<(SELECT date_trunc('milliseconds',started_at) FROM master_internal.commercial_sync_runs WHERE id=target) THEN RETURN false; END IF;
  UPDATE master_leads.commercial_leads SET information_status='DESATUALIZADA' WHERE connection_id=conn AND external_contact_id=contact AND case_status='ABERTO' AND responsibility IN ('SUPERVISAO','VENDEDOR') AND (last_observed_at IS NULL OR last_observed_at<observed);
  RETURN true;
END $$;

CREATE FUNCTION master_automation.checkpoint(target uuid,known uuid,manager uuid,cursor_pages jsonb,observation_count int,failure_count int,discarded_count int,page_count int,latency int,final_status text DEFAULT NULL) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE conn uuid;
BEGIN
  conn:=master_automation.valid_run(target,true);
  IF conn IS NULL OR cursor_pages IS NULL OR jsonb_typeof(cursor_pages)<>'object' OR octet_length(cursor_pages::text)>20000 OR (SELECT count(*) FROM jsonb_object_keys(cursor_pages))>200
    OR EXISTS(SELECT FROM jsonb_each(cursor_pages) e WHERE e.key !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' OR jsonb_typeof(e.value)<>'number' OR (e.value #>> '{}') !~ '^[1-9][0-9]{0,4}$' OR (length(e.value #>> '{}')=5 AND (e.value #>> '{}')<>'10000'))
    OR observation_count IS NULL OR failure_count IS NULL OR discarded_count IS NULL OR page_count IS NULL OR latency IS NULL OR observation_count NOT BETWEEN 0 AND 100000 OR failure_count NOT BETWEEN 0 AND 100000 OR discarded_count NOT BETWEEN 0 AND 100000 OR page_count NOT BETWEEN 0 AND 100000 OR latency NOT BETWEEN 0 AND 55000
    OR (final_status IS NOT NULL AND final_status NOT IN ('CONCLUIDA','PARCIAL','FALHA')) THEN RETURN false; END IF;
  UPDATE master_internal.commercial_sync_runs r SET known_after=known,manager_after=manager,discovery_pages=cursor_pages,observations=observation_count,failures=failure_count,discarded=discarded_count,pages=page_count,max_latency_ms=greatest(coalesce(r.max_latency_ms,0),latency),status=coalesce(final_status,r.status),finished_at=CASE WHEN final_status IS NULL THEN NULL ELSE clock_timestamp() END
    WHERE r.id=target AND r.status='EXECUTANDO' AND r.observations<=observation_count AND r.failures<=failure_count AND r.discarded<=discarded_count AND r.pages<=page_count;
  RETURN FOUND;
END $$;

-- Shared persistence of owner-based observations. The original fictitious
-- reconciliation and the service use this same transaction, with different
-- entry points. Independent sector-proof observations remain unchanged.
CREATE FUNCTION master_automation.apply_owner_observation(target uuid,observation_id uuid,contact text,observed timestamptz,external_manager text,open_case boolean,contact_name text,confirmed_outside boolean) RETURNS text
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
      AND c.responsibility_scope_mode='SIMULACAO' AND r.status='EXECUTANDO' AND r.expires_at>clock_timestamp()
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

CREATE FUNCTION master_automation.observe(target uuid,observation_id uuid,contact text,observed timestamptz,external_manager text,open_case boolean,contact_name text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  -- Lock in the same order as the existing recorder and administrative changes.
  LOCK TABLE public.profiles IN ROW EXCLUSIVE MODE;
  LOCK TABLE master_leads.commercial_leads IN SHARE ROW EXCLUSIVE MODE;
  IF master_automation.valid_run(target,true) IS NULL THEN RETURN 'NAO_ELEGIVEL'; END IF;
  -- No arbitrary declaration of another sector by the service. A missing or
  -- suspended mapping is unknown and removes active visibility.
  RETURN master_automation.apply_owner_observation(target,observation_id,contact,observed,external_manager,open_case,contact_name,false);
END $$;

CREATE FUNCTION master_automation.diagnostics() RETURNS TABLE(
  service_enabled boolean,interval_seconds int,last_started timestamptz,last_finished timestamptz,last_status text,last_success timestamptz,heartbeat text,
  observations int,failures int,pages int,discarded int,duration_ms int,max_latency_ms int,known_total int,fresh_total int,expired_total int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(s.simulation_enabled AND master_automation.source_allowed(c.id),false),coalesce(s.interval_seconds,60),r.started_at,r.finished_at,r.status,
   (SELECT max(rr.finished_at) FROM master_internal.commercial_sync_runs rr WHERE rr.connection_id=c.id AND rr.service_generation IS NOT NULL AND rr.status IN ('CONCLUIDA','PARCIAL') AND rr.observations>0),
   CASE WHEN r.started_at IS NULL THEN 'SEM_REGISTRO' WHEN r.started_at<statement_timestamp()-make_interval(secs=>3*coalesce(s.interval_seconds,60)) THEN 'ATRASADA' ELSE 'RECENTE' END,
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
               c.responsibility_scope_mode='SIMULACAO' AND c.responsibility_scope_valid_from<=l.last_observed_at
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

-- New schema only: no PUBLIC execution, no direct table grants, no role
-- membership in master_app/master_mcp_runtime and no credentials in SQL.
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA master_automation FROM PUBLIC,master_app,master_mcp_service,master_identity_runtime,master_mcp_runtime;
DO $$ DECLARE role_name text; BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS(SELECT FROM pg_catalog.pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON SCHEMA master_automation FROM %I',role_name);
      EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA master_automation FROM %I',role_name);
      EXECUTE format('REVOKE ALL ON master_internal.mcp_service_control,master_internal.mcp_service_events FROM %I',role_name);
    END IF;
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION master_automation.approve_simulation(uuid,int),master_automation.owner_stop(uuid,text),master_automation.diagnostics() TO master_app;
GRANT EXECUTE ON FUNCTION master_automation.reserve_run(uuid,timestamptz,int),master_automation.check_run(uuid),master_automation.take_credential(uuid,int),master_automation.finish_refresh(uuid,uuid,uuid,jsonb,int),master_automation.finish_uncredentialed(uuid),master_automation.stop_service_run(uuid,text,uuid),master_automation.known_contacts(uuid,uuid,int),master_automation.eligible_managers(uuid),master_automation.observe(uuid,uuid,text,timestamptz,text,boolean,text),master_automation.unavailable(uuid,text,timestamptz),master_automation.checkpoint(uuid,uuid,uuid,jsonb,int,int,int,int,int,text) TO master_mcp_service;
