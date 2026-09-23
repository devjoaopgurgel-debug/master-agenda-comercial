-- Integra os alertas persistentes à tabela de notificações já existente.
-- Nenhuma notificação, alerta, meta ou dado comercial existente é alterado.

CREATE SCHEMA IF NOT EXISTS master_internal;
REVOKE ALL ON SCHEMA master_internal FROM PUBLIC;
GRANT USAGE ON SCHEMA master_internal TO master_app;

CREATE FUNCTION master_internal.create_performance_alert_notification(
  alert_id uuid,
  alert_event text,
  notification_title text,
  notification_body text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  alert_row public.performance_metric_alerts%ROWTYPE;
  actor_id uuid;
  inserted_rows integer;
BEGIN
  actor_id := public.master_user();
  IF actor_id IS NULL THEN
    RAISE EXCEPTION 'authenticated actor required';
  END IF;

  SELECT * INTO alert_row
  FROM public.performance_metric_alerts
  WHERE id = alert_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'performance alert not found';
  END IF;

  IF NOT public.master_admin() AND alert_row.seller_id <> actor_id THEN
    RAISE EXCEPTION 'performance alert access denied';
  END IF;

  IF alert_event NOT IN ('ATENCAO','CRITICO','META_ALCANCADA') THEN
    RAISE EXCEPTION 'invalid performance notification event';
  END IF;

  IF alert_event = 'ATENCAO'
     AND NOT (alert_row.active AND alert_row.origin_status = 'ATENCAO')
  THEN
    RAISE EXCEPTION 'attention event does not match alert state';
  ELSIF alert_event = 'CRITICO' AND NOT alert_row.active THEN
    RAISE EXCEPTION 'critical event requires an active alert';
  ELSIF alert_event = 'META_ALCANCADA'
        AND NOT (
          NOT alert_row.active
          AND alert_row.resolution = 'ATINGIU_META'
        )
  THEN
    RAISE EXCEPTION 'achievement event does not match alert state';
  END IF;

  IF length(trim(notification_title)) NOT BETWEEN 1 AND 160
     OR length(trim(notification_body)) NOT BETWEEN 1 AND 1000
  THEN
    RAISE EXCEPTION 'invalid performance notification content';
  END IF;

  INSERT INTO public.notifications(user_id,appointment_id,title,body,unique_key)
  VALUES(
    alert_row.seller_id,
    NULL,
    notification_title,
    notification_body,
    'performance:' || alert_row.id::text || ':' || alert_event
  )
  ON CONFLICT(unique_key) DO NOTHING;

  GET DIAGNOSTICS inserted_rows = ROW_COUNT;
  RETURN inserted_rows = 1;
END;
$$;

REVOKE EXECUTE ON FUNCTION master_internal.create_performance_alert_notification(
  uuid, text, text, text
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION master_internal.create_performance_alert_notification(
  uuid, text, text, text
) TO master_app;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE EXECUTE ON FUNCTION master_internal.create_performance_alert_notification(uuid, text, text, text) FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE EXECUTE ON FUNCTION master_internal.create_performance_alert_notification(uuid, text, text, text) FROM authenticated';
  END IF;
END;
$$;
