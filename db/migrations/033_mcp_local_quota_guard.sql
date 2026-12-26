-- An owner-verified Free-plan reading supplements the total dispatch budget.
-- No observation is seeded. An absent or expired observation prevents calls.
CREATE TABLE master_internal.mcp_quota_baseline (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  measured_at timestamptz NOT NULL CHECK (isfinite(measured_at)),
  cycle_ends_at timestamptz NOT NULL CHECK (isfinite(cycle_ends_at)),
  invocations bigint NOT NULL CHECK (invocations BETWEEN 0 AND 500000),
  egress_bytes bigint NOT NULL CHECK (egress_bytes BETWEEN 0 AND 5000000000),
  logs_bytes bigint NOT NULL CHECK (logs_bytes BETWEEN 0 AND 1000000000),
  CHECK (cycle_ends_at > measured_at AND cycle_ends_at <= measured_at + interval '32 days')
);
ALTER TABLE master_internal.mcp_quota_baseline ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON master_internal.mcp_quota_baseline
  FROM PUBLIC,master_app,master_mcp_runtime,master_identity_runtime,master_mcp_service;

-- Deliberately overlap any dispatches already included in the dashboard reading.
-- Reserve 128 KiB of egress and 16 KiB of logs per allocated slot, whether or not
-- that slot reaches the executor. These reserves are estimates, not billing data.
CREATE FUNCTION master_automation.local_quota(pending integer)
RETURNS TABLE(invocations bigint,egress bigint,logs bigint)
LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
  WITH tick AS (SELECT clock_timestamp() AS now_at),
  usage_window AS (
    SELECT now_at,(now_at AT TIME ZONE 'UTC')::date AS utc_day FROM tick
  ),
  dispatches AS (
    SELECT coalesce(sum(d.count),0) + pending AS rounds
    FROM usage_window w
    LEFT JOIN master_internal.mcp_dispatch_days d ON d.day BETWEEN w.utc_day-31 AND w.utc_day
  )
  SELECT b.invocations+d.rounds,b.egress_bytes+d.rounds*131072,b.logs_bytes+d.rounds*16384
  FROM master_internal.mcp_quota_baseline b CROSS JOIN usage_window w CROSS JOIN dispatches d
  WHERE b.singleton AND pending IN (0,1)
    AND b.measured_at <= w.now_at AND w.now_at < b.measured_at + interval '7 days'
    AND w.now_at < b.cycle_ends_at
$$;

CREATE FUNCTION master_automation.local_quota_has_headroom()
RETURNS boolean
LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
  SELECT coalesce((SELECT invocations<350000 AND egress<3500000000 AND logs<700000000
    FROM master_automation.local_quota(1)),false)
$$;

ALTER FUNCTION master_automation.allocate_dispatch(uuid,timestamptz) RENAME TO allocate_dispatch_core;
CREATE FUNCTION master_automation.allocate_dispatch(target uuid,slot timestamptz)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  -- One shared budget for the company, serialized before allocating any slot.
  PERFORM 1 FROM master_internal.mcp_quota_baseline WHERE singleton FOR UPDATE;
  IF NOT FOUND OR NOT master_automation.local_quota_has_headroom() THEN RETURN false; END IF;
  RETURN master_automation.allocate_dispatch_core(target,slot);
END $$;

CREATE FUNCTION master_automation.record_local_quota(target uuid,slot timestamptz)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE usage_row record;
BEGIN
  SELECT * INTO usage_row FROM master_automation.local_quota(0);
  RETURN master_automation.record_quota(target,slot,usage_row.invocations,usage_row.egress,usage_row.logs);
END $$;

REVOKE ALL ON FUNCTION master_automation.local_quota(integer),master_automation.local_quota_has_headroom(),
  master_automation.allocate_dispatch_core(uuid,timestamptz),master_automation.allocate_dispatch(uuid,timestamptz),
  master_automation.record_local_quota(uuid,timestamptz),master_automation.record_quota(uuid,timestamptz,bigint,bigint,bigint)
  FROM PUBLIC,master_app,master_mcp_runtime,master_identity_runtime,master_mcp_service;
GRANT EXECUTE ON FUNCTION master_automation.record_local_quota(uuid,timestamptz) TO master_mcp_service;

DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON master_internal.mcp_quota_baseline FROM %I',role_name);
      EXECUTE format('REVOKE ALL ON FUNCTION master_automation.local_quota(integer),master_automation.local_quota_has_headroom(),
        master_automation.allocate_dispatch_core(uuid,timestamptz),master_automation.allocate_dispatch(uuid,timestamptz),
        master_automation.record_local_quota(uuid,timestamptz) FROM %I',role_name);
    END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION master_automation.real_state() RETURNS text
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN master_internal.current_special_access() IS DISTINCT FROM 'TECHNICAL_OWNER' THEN 'BLOQUEADA'
 ELSE coalesce((SELECT CASE WHEN s.real_enabled
     AND (s.quota_blocked OR NOT master_automation.local_quota_has_headroom()) THEN 'COTA_BLOQUEADA'
    WHEN s.real_enabled AND master_automation.source_allowed(c.id) THEN 'AUTORIZADA'
    WHEN c.responsibility_scope_mode='HOMOLOGADA' THEN 'PREPARADA' ELSE 'BLOQUEADA' END
  FROM master_internal.integration_connections c LEFT JOIN master_internal.mcp_service_control s ON s.connection_id=c.id
  WHERE c.company_id='210917' AND c.provider='BOTCONVERSA'),'BLOQUEADA') END
$$;
