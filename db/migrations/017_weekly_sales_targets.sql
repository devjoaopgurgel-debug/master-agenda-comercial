-- 017: Metas semanais, independentes das metas mensais e dos dados legados.
-- NÃO executar em produção sem aprovação; a migração é aditiva.
CREATE TABLE public.sales_target_weeks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id uuid NOT NULL REFERENCES public.profiles(id),
  week_start date NOT NULL CHECK (extract(isodow from week_start) = 1),
  segment text NOT NULL CHECK (segment IN ('FORMATURA', 'CORPORATIVO_SOCIAL')),
  revenue_target numeric(14,2) NOT NULL CHECK(revenue_target >= 0),
  adhesions_target integer CHECK (adhesions_target >= 0),
  contracts_target integer CHECK (contracts_target >= 0),
  version integer NOT NULL DEFAULT 1 CHECK(version > 0),
  created_by uuid NOT NULL REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sales_target_week_shape CHECK (
    (segment = 'FORMATURA' AND adhesions_target IS NOT NULL AND contracts_target IS NOT NULL)
    OR (segment = 'CORPORATIVO_SOCIAL' AND adhesions_target IS NULL AND contracts_target IS NULL)
  ),
  UNIQUE(seller_id, week_start, segment)
);
CREATE INDEX sales_target_weeks_by_period ON public.sales_target_weeks(week_start, seller_id);
CREATE TABLE public.sales_target_week_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_id uuid NOT NULL REFERENCES public.sales_target_weeks(id),
  seller_id uuid NOT NULL REFERENCES public.profiles(id),
  week_start date NOT NULL,
  segment text NOT NULL,
  actor_id uuid REFERENCES public.profiles(id),
  action text NOT NULL CHECK (action IN ('CRIACAO','ALTERACAO')),
  changes jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sales_target_week_history_by_target ON public.sales_target_week_history(target_id,created_at DESC);

ALTER TABLE public.sales_target_weeks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_target_weeks FORCE ROW LEVEL SECURITY;
CREATE POLICY sales_target_weeks_select ON public.sales_target_weeks
  FOR SELECT TO master_app USING (public.master_admin() OR seller_id = public.master_user());
CREATE POLICY sales_target_weeks_insert ON public.sales_target_weeks
  FOR INSERT TO master_app WITH CHECK (public.master_admin() AND created_by = public.master_user());
CREATE POLICY sales_target_weeks_update ON public.sales_target_weeks
  FOR UPDATE TO master_app USING (public.master_admin()) WITH CHECK (public.master_admin());
GRANT SELECT ON public.sales_target_weeks TO master_app;
GRANT INSERT (seller_id,week_start,segment,revenue_target,adhesions_target,contracts_target,created_by)
  ON public.sales_target_weeks TO master_app;
GRANT UPDATE (revenue_target,adhesions_target,contracts_target) ON public.sales_target_weeks TO master_app;

ALTER TABLE public.sales_target_week_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_target_week_history FORCE ROW LEVEL SECURITY;
CREATE POLICY sales_target_week_history_select ON public.sales_target_week_history
  FOR SELECT TO master_app USING (public.master_admin() OR seller_id = public.master_user());
GRANT SELECT ON public.sales_target_week_history TO master_app;

CREATE FUNCTION public.audit_sales_target_week() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF TG_OP='UPDATE' AND (
    OLD.revenue_target IS DISTINCT FROM NEW.revenue_target OR
    OLD.adhesions_target IS DISTINCT FROM NEW.adhesions_target OR
    OLD.contracts_target IS DISTINCT FROM NEW.contracts_target
  ) THEN
    NEW.version := OLD.version + 1;
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER prepare_week_target BEFORE UPDATE ON public.sales_target_weeks
  FOR EACH ROW EXECUTE FUNCTION public.audit_sales_target_week();

CREATE FUNCTION public.record_sales_target_week() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF TG_OP='INSERT' OR
    OLD.revenue_target IS DISTINCT FROM NEW.revenue_target OR
    OLD.adhesions_target IS DISTINCT FROM NEW.adhesions_target OR
    OLD.contracts_target IS DISTINCT FROM NEW.contracts_target THEN
    INSERT INTO public.sales_target_week_history(
      target_id,seller_id,week_start,segment,actor_id,action,changes
    ) VALUES(
      NEW.id,NEW.seller_id,NEW.week_start,NEW.segment,public.master_user(),
      CASE WHEN TG_OP='INSERT' THEN 'CRIACAO' ELSE 'ALTERACAO' END,
      jsonb_build_object(
        'revenue_target', jsonb_build_object('before', CASE WHEN TG_OP='UPDATE' THEN to_jsonb(OLD.revenue_target) ELSE NULL END,'after',to_jsonb(NEW.revenue_target)),
        'adhesions_target', jsonb_build_object('before', CASE WHEN TG_OP='UPDATE' THEN to_jsonb(OLD.adhesions_target) ELSE NULL END,'after',to_jsonb(NEW.adhesions_target)),
        'contracts_target', jsonb_build_object('before', CASE WHEN TG_OP='UPDATE' THEN to_jsonb(OLD.contracts_target) ELSE NULL END,'after',to_jsonb(NEW.contracts_target))
      )
    );
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER history_week_target AFTER INSERT OR UPDATE ON public.sales_target_weeks
  FOR EACH ROW EXECUTE FUNCTION public.record_sales_target_week();
REVOKE ALL ON FUNCTION public.audit_sales_target_week() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.record_sales_target_week() FROM PUBLIC;
