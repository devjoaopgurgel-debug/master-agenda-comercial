-- Run only after explicitly approved publication/configuration.
-- Prerequisites: pg_cron, pg_net, pgcrypto and Vault installed; the project URL
-- and per-integration HMAC secret stored by the operator in Vault beforehand.
-- No key or credential appears in the scheduled command or network queue.
CREATE OR REPLACE FUNCTION master_automation.dispatch_maju_sync() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE target uuid; slot_seconds bigint; slot timestamptz; secret text; endpoint text;
BEGIN
  -- Retain only one week of this new job's technical execution metadata.
  -- Existing jobs and all commercial history are untouched.
  DELETE FROM cron.job_run_details d USING cron.job j
    WHERE d.jobid=j.jobid AND j.jobname='maju-commercial-sync' AND d.end_time<clock_timestamp()-interval '7 days';
  SELECT c.id INTO target FROM master_internal.integration_connections c
    JOIN master_internal.mcp_service_control s ON s.connection_id=c.id
    WHERE c.company_id='210917' AND c.provider='BOTCONVERSA' AND s.real_enabled;
  IF target IS NULL THEN RETURN; END IF;
  SELECT decrypted_secret INTO secret FROM vault.decrypted_secrets WHERE name='maju_mcp_scheduler_secret';
  SELECT decrypted_secret INTO endpoint FROM vault.decrypted_secrets WHERE name='maju_mcp_edge_url';
  IF secret IS NULL OR secret !~ '^[A-Za-z0-9_-]{43}$' OR endpoint IS NULL
    OR endpoint !~ '^https://[a-z0-9]{20}[.]supabase[.]co/functions/v1/maju-sync$' THEN RETURN; END IF;
  slot_seconds:=floor(extract(epoch FROM clock_timestamp())/120)::bigint*120;
  slot:=to_timestamp(slot_seconds);
  IF NOT master_automation.allocate_dispatch(target,slot) THEN RETURN; END IF;
  PERFORM net.http_post(url:=endpoint,body:='{}'::jsonb,headers:=jsonb_build_object(
    'Content-Type','application/json','X-Maju-Slot',slot_seconds::text,
    'X-Maju-Signature',encode(extensions.hmac(slot_seconds::text,secret,'sha256'),'hex')),
    timeout_milliseconds:=60000);
END $$;
REVOKE ALL ON FUNCTION master_automation.dispatch_maju_sync() FROM PUBLIC,master_app,master_mcp_service,master_mcp_runtime,master_identity_runtime;
DO $$ DECLARE role_name text; BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS(SELECT FROM pg_catalog.pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION master_automation.dispatch_maju_sync() FROM %I',role_name);
    END IF;
  END LOOP;
END $$;
-- Explicitly disabled until the final authorized operation.
-- SELECT cron.schedule('maju-commercial-sync', '*/2 * * * *', 'SELECT master_automation.dispatch_maju_sync()');
-- SELECT cron.unschedule('maju-commercial-sync');
