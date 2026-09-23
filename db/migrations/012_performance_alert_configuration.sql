-- Configuração administrativa e base persistente para alertas de desempenho.
-- Esta migration somente cria estruturas novas; não altera metas, vendas,
-- compromissos ou qualquer histórico existente.

CREATE TABLE public.performance_alert_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT false,
  starts_on_day integer NOT NULL DEFAULT 5 CHECK (starts_on_day BETWEEN 1 AND 31),
  on_track_min numeric(5,2) NOT NULL DEFAULT 90 CHECK (on_track_min BETWEEN 0 AND 100),
  attention_min numeric(5,2) NOT NULL DEFAULT 70 CHECK (attention_min BETWEEN 0 AND 100),
  updated_by uuid REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT performance_alert_threshold_order CHECK (attention_min <= on_track_min)
);

INSERT INTO public.performance_alert_settings(singleton)
VALUES (true)
ON CONFLICT (singleton) DO NOTHING;

CREATE TABLE public.performance_alert_monitors (
  segment text NOT NULL CHECK (segment IN ('FORMATURA','CORPORATIVO_SOCIAL')),
  metric text NOT NULL CHECK (metric IN ('FATURAMENTO','CONTRATOS')),
  enabled boolean NOT NULL DEFAULT true,
  updated_by uuid REFERENCES public.profiles(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (segment, metric),
  CONSTRAINT performance_alert_monitor_shape CHECK (
    (segment = 'FORMATURA' AND metric IN ('FATURAMENTO','CONTRATOS'))
    OR (segment = 'CORPORATIVO_SOCIAL' AND metric = 'FATURAMENTO')
  )
);

INSERT INTO public.performance_alert_monitors(segment, metric)
VALUES
  ('FORMATURA', 'FATURAMENTO'),
  ('FORMATURA', 'CONTRATOS'),
  ('CORPORATIVO_SOCIAL', 'FATURAMENTO')
ON CONFLICT (segment, metric) DO NOTHING;

-- O vínculo composto impede que um alerta seja associado a uma meta de outro
-- vendedor, período ou segmento. A chave primária antiga permanece intacta.
ALTER TABLE public.sales_target_segments
  ADD CONSTRAINT sales_target_segments_alert_identity
  UNIQUE (id, seller_id, year, month, segment);

CREATE TABLE public.performance_metric_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id uuid NOT NULL REFERENCES public.profiles(id),
  target_id uuid NOT NULL,
  year integer NOT NULL CHECK (year BETWEEN 2020 AND 2200),
  month integer NOT NULL CHECK (month BETWEEN 1 AND 12),
  segment text NOT NULL CHECK (segment IN ('FORMATURA','CORPORATIVO_SOCIAL')),
  metric text NOT NULL CHECK (metric IN ('FATURAMENTO','CONTRATOS')),
  origin_status text NOT NULL CHECK (origin_status IN ('ATENCAO','CRITICO')),
  origin_attainment numeric(7,2) NOT NULL CHECK (origin_attainment BETWEEN 0 AND 1000),
  entered_at timestamptz NOT NULL DEFAULT now(),
  active boolean NOT NULL DEFAULT true,
  released_at timestamptz,
  released_by uuid REFERENCES public.profiles(id),
  resolution text CHECK (resolution IN ('ATINGIU_META','LIBERADO_MANUALMENTE')),
  CONSTRAINT performance_metric_alert_target_fk FOREIGN KEY (
    target_id, seller_id, year, month, segment
  ) REFERENCES public.sales_target_segments(
    id, seller_id, year, month, segment
  ),
  CONSTRAINT performance_metric_alert_shape CHECK (
    (segment = 'FORMATURA' AND metric IN ('FATURAMENTO','CONTRATOS'))
    OR (segment = 'CORPORATIVO_SOCIAL' AND metric = 'FATURAMENTO')
  ),
  CONSTRAINT performance_metric_alert_release_shape CHECK (
    (active AND released_at IS NULL AND released_by IS NULL AND resolution IS NULL)
    OR (NOT active AND released_at IS NOT NULL AND resolution IS NOT NULL)
  )
);

CREATE UNIQUE INDEX performance_metric_alerts_one_active_metric
  ON public.performance_metric_alerts(seller_id, year, month, segment, metric)
  WHERE active;

CREATE INDEX performance_metric_alerts_seller_active
  ON public.performance_metric_alerts(seller_id, year, month, entered_at DESC)
  WHERE active;

CREATE INDEX performance_metric_alerts_seller_period
  ON public.performance_metric_alerts(
    seller_id, year DESC, month DESC, entered_at DESC
  );

CREATE INDEX performance_metric_alerts_target
  ON public.performance_metric_alerts(target_id);

CREATE INDEX performance_metric_alerts_release_actor
  ON public.performance_metric_alerts(released_by)
  WHERE released_by IS NOT NULL;

ALTER TABLE public.performance_alert_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.performance_alert_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE public.performance_alert_monitors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.performance_alert_monitors FORCE ROW LEVEL SECURITY;
ALTER TABLE public.performance_metric_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.performance_metric_alerts FORCE ROW LEVEL SECURITY;

CREATE POLICY performance_alert_settings_admin
  ON public.performance_alert_settings FOR ALL TO master_app
  USING(public.master_admin()) WITH CHECK(public.master_admin());

CREATE POLICY performance_alert_monitors_admin
  ON public.performance_alert_monitors FOR ALL TO master_app
  USING(public.master_admin()) WITH CHECK(public.master_admin());

CREATE POLICY performance_metric_alerts_read
  ON public.performance_metric_alerts FOR SELECT TO master_app
  USING(public.master_admin() OR seller_id = public.master_user());

CREATE POLICY performance_metric_alerts_release
  ON public.performance_metric_alerts FOR UPDATE TO master_app
  USING(public.master_admin()) WITH CHECK(public.master_admin());

GRANT SELECT, INSERT, UPDATE ON public.performance_alert_settings TO master_app;
GRANT SELECT, INSERT, UPDATE ON public.performance_alert_monitors TO master_app;
GRANT SELECT ON public.performance_metric_alerts TO master_app;

REVOKE ALL ON public.performance_alert_settings FROM PUBLIC;
REVOKE ALL ON public.performance_alert_monitors FROM PUBLIC;
REVOKE ALL ON public.performance_metric_alerts FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON public.performance_alert_settings FROM anon';
    EXECUTE 'REVOKE ALL ON public.performance_alert_monitors FROM anon';
    EXECUTE 'REVOKE ALL ON public.performance_metric_alerts FROM anon';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON public.performance_alert_settings FROM authenticated';
    EXECUTE 'REVOKE ALL ON public.performance_alert_monitors FROM authenticated';
    EXECUTE 'REVOKE ALL ON public.performance_metric_alerts FROM authenticated';
  END IF;
END;
$$;
