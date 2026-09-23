-- Permite que o motor server-side registre alertas apenas para o próprio
-- vendedor autenticado ou para a administração. A remoção manual continua
-- exclusiva da administração; vendedor só pode encerrar o próprio alerta ao
-- atingir a meta, validado pelo banco com o realizado comercial existente.

CREATE SCHEMA IF NOT EXISTS master_internal;
REVOKE ALL ON SCHEMA master_internal FROM PUBLIC;
GRANT USAGE ON SCHEMA master_internal TO master_app;

CREATE OR REPLACE FUNCTION master_internal.performance_alert_metric_reached_target(
  alert_seller_id uuid,
  alert_year integer,
  alert_month integer,
  alert_segment text,
  alert_metric text
)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  WITH actor AS (
    SELECT public.master_user() AS id, public.master_admin() AS is_admin
  ), target AS (
    SELECT revenue_target, contracts_target
    FROM public.sales_target_segments
    CROSS JOIN actor
    WHERE actor.id IS NOT NULL
      AND (actor.is_admin OR actor.id = alert_seller_id)
      AND seller_id = alert_seller_id
      AND year = alert_year
      AND month = alert_month
      AND segment = alert_segment
      AND archived_at IS NULL
  ), realized AS (
    SELECT
      coalesce(sum(a.opportunity_value) FILTER (WHERE a.opportunity_stage = 'GANHO'), 0) AS revenue,
      count(*) FILTER (WHERE a.opportunity_stage = 'GANHO')::integer AS contracts
    FROM public.appointments a
    WHERE a.owner_id = alert_seller_id
      AND a.deleted_at IS NULL
      AND a.is_opportunity
      AND a.opportunity_stage = 'GANHO'
      AND a.opportunity_closed_at >= make_date(alert_year, alert_month, 1)
      AND a.opportunity_closed_at < (make_date(alert_year, alert_month, 1) + interval '1 month')
      AND (
        (alert_segment = 'FORMATURA' AND a.category = 'Formatura')
        OR (
          alert_segment = 'CORPORATIVO_SOCIAL'
          AND a.category IN ('Corporativo','Casamento','Batizado','Aniversário')
        )
      )
  )
  SELECT coalesce((
    SELECT CASE
      WHEN alert_metric = 'FATURAMENTO'
        THEN target.revenue_target > 0 AND realized.revenue >= target.revenue_target
      WHEN alert_metric = 'CONTRATOS'
        THEN target.contracts_target > 0 AND realized.contracts >= target.contracts_target
      ELSE false
    END
    FROM target CROSS JOIN realized
  ), false);
$$;

REVOKE EXECUTE ON FUNCTION master_internal.performance_alert_metric_reached_target(uuid, integer, integer, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION master_internal.performance_alert_metric_reached_target(uuid, integer, integer, text, text) TO master_app;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE EXECUTE ON FUNCTION master_internal.performance_alert_metric_reached_target(uuid, integer, integer, text, text) FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE EXECUTE ON FUNCTION master_internal.performance_alert_metric_reached_target(uuid, integer, integer, text, text) FROM authenticated';
  END IF;
END;
$$;

CREATE POLICY performance_alert_settings_engine_read
  ON public.performance_alert_settings FOR SELECT TO master_app
  USING(public.master_user() IS NOT NULL);

CREATE POLICY performance_alert_monitors_engine_read
  ON public.performance_alert_monitors FOR SELECT TO master_app
  USING(public.master_user() IS NOT NULL);

CREATE POLICY performance_metric_alerts_create
  ON public.performance_metric_alerts FOR INSERT TO master_app
  WITH CHECK(
    public.master_admin() OR seller_id = public.master_user()
  );

DROP POLICY performance_metric_alerts_release ON public.performance_metric_alerts;

CREATE POLICY performance_metric_alerts_update
  ON public.performance_metric_alerts FOR UPDATE TO master_app
  USING(
    public.master_admin()
    OR (seller_id = public.master_user() AND active)
  )
  WITH CHECK(
    public.master_admin()
    OR (
      seller_id = public.master_user()
      AND active = false
      AND released_by IS NULL
      AND resolution = 'ATINGIU_META'
      AND master_internal.performance_alert_metric_reached_target(
        seller_id, year, month, segment, metric
      )
    )
  );

GRANT INSERT ON public.performance_metric_alerts TO master_app;
GRANT UPDATE (active, released_at, released_by, resolution)
  ON public.performance_metric_alerts TO master_app;
