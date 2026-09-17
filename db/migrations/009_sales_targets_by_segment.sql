-- Metas mensais segmentadas sem alterar ou migrar os dados históricos de
-- sales_targets/sales_target_history.

CREATE TABLE public.sales_target_segments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id uuid NOT NULL REFERENCES public.profiles(id),
  year integer NOT NULL CHECK(year BETWEEN 2020 AND 2200),
  month integer NOT NULL CHECK(month BETWEEN 1 AND 12),
  segment text NOT NULL CHECK(segment IN ('FORMATURA','CORPORATIVO_SOCIAL')),
  revenue_target numeric(14,2) NOT NULL CHECK(revenue_target >= 0),
  adhesions_target integer CHECK(adhesions_target >= 0),
  contracts_target integer CHECK(contracts_target >= 0),
  version integer NOT NULL DEFAULT 1 CHECK(version > 0),
  created_by uuid NOT NULL REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(seller_id, year, month, segment),
  CONSTRAINT sales_target_segment_shape CHECK (
    (
      segment = 'FORMATURA'
      AND adhesions_target IS NOT NULL
      AND contracts_target IS NOT NULL
    )
    OR
    (
      segment = 'CORPORATIVO_SOCIAL'
      AND adhesions_target IS NULL
      AND contracts_target IS NULL
    )
  )
);

CREATE INDEX sales_target_segments_period
  ON public.sales_target_segments(year, month, seller_id);

CREATE INDEX sales_target_segments_created_by
  ON public.sales_target_segments(created_by);

CREATE TABLE public.sales_target_segment_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_id uuid NOT NULL REFERENCES public.sales_target_segments(id),
  seller_id uuid NOT NULL REFERENCES public.profiles(id),
  year integer NOT NULL CHECK(year BETWEEN 2020 AND 2200),
  month integer NOT NULL CHECK(month BETWEEN 1 AND 12),
  segment text NOT NULL CHECK(segment IN ('FORMATURA','CORPORATIVO_SOCIAL')),
  actor_id uuid REFERENCES public.profiles(id),
  actor_name text NOT NULL,
  changes jsonb NOT NULL CHECK(jsonb_typeof(changes) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX sales_target_segment_history_target
  ON public.sales_target_segment_history(target_id, created_at DESC);

CREATE INDEX sales_target_segment_history_seller_period
  ON public.sales_target_segment_history(seller_id, year, month, created_at DESC);

CREATE INDEX sales_target_segment_history_actor
  ON public.sales_target_segment_history(actor_id)
  WHERE actor_id IS NOT NULL;

ALTER TABLE public.sales_target_segments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_target_segments FORCE ROW LEVEL SECURITY;

CREATE POLICY sales_target_segment_read
  ON public.sales_target_segments FOR SELECT TO master_app
  USING(public.master_admin() OR seller_id = public.master_user());

CREATE POLICY sales_target_segment_insert
  ON public.sales_target_segments FOR INSERT TO master_app
  WITH CHECK(public.master_admin());

CREATE POLICY sales_target_segment_update
  ON public.sales_target_segments FOR UPDATE TO master_app
  USING(public.master_admin()) WITH CHECK(public.master_admin());

GRANT SELECT ON public.sales_target_segments TO master_app;

GRANT INSERT (
  seller_id,
  year,
  month,
  segment,
  revenue_target,
  adhesions_target,
  contracts_target,
  created_by
) ON public.sales_target_segments TO master_app;

GRANT UPDATE (
  revenue_target,
  adhesions_target,
  contracts_target
) ON public.sales_target_segments TO master_app;

ALTER TABLE public.sales_target_segment_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_target_segment_history FORCE ROW LEVEL SECURITY;

CREATE POLICY sales_target_segment_history_read
  ON public.sales_target_segment_history FOR SELECT TO master_app
  USING(public.master_admin() OR seller_id = public.master_user());

GRANT SELECT ON public.sales_target_segment_history TO master_app;

CREATE FUNCTION public.prepare_sales_target_segment_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD.revenue_target IS DISTINCT FROM NEW.revenue_target
     OR OLD.adhesions_target IS DISTINCT FROM NEW.adhesions_target
     OR OLD.contracts_target IS DISTINCT FROM NEW.contracts_target
  THEN
    NEW.version := OLD.version + 1;
    NEW.updated_at := now();
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER prepare_sales_target_segment
  BEFORE UPDATE ON public.sales_target_segments
  FOR EACH ROW EXECUTE FUNCTION public.prepare_sales_target_segment_update();

CREATE FUNCTION public.record_sales_target_segment_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  actor uuid;
  actor_label text;
  diffs jsonb := '{}';
BEGIN
  actor := public.master_user();
  SELECT name INTO actor_label FROM public.profiles WHERE id = actor;

  IF TG_OP = 'INSERT'
     OR OLD.revenue_target IS DISTINCT FROM NEW.revenue_target
  THEN
    diffs := diffs || jsonb_build_object(
      'revenue_target',
      jsonb_build_object(
        'before', CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD.revenue_target) ELSE NULL END,
        'after', to_jsonb(NEW.revenue_target)
      )
    );
  END IF;

  IF TG_OP = 'INSERT'
     OR OLD.adhesions_target IS DISTINCT FROM NEW.adhesions_target
  THEN
    diffs := diffs || jsonb_build_object(
      'adhesions_target',
      jsonb_build_object(
        'before', CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD.adhesions_target) ELSE NULL END,
        'after', to_jsonb(NEW.adhesions_target)
      )
    );
  END IF;

  IF TG_OP = 'INSERT'
     OR OLD.contracts_target IS DISTINCT FROM NEW.contracts_target
  THEN
    diffs := diffs || jsonb_build_object(
      'contracts_target',
      jsonb_build_object(
        'before', CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD.contracts_target) ELSE NULL END,
        'after', to_jsonb(NEW.contracts_target)
      )
    );
  END IF;

  IF diffs = '{}'::jsonb THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.sales_target_segment_history(
    target_id,
    seller_id,
    year,
    month,
    segment,
    actor_id,
    actor_name,
    changes
  ) VALUES (
    NEW.id,
    NEW.seller_id,
    NEW.year,
    NEW.month,
    NEW.segment,
    actor,
    coalesce(actor_label, 'Sistema'),
    diffs
  );

  RETURN NEW;
END;
$$;

CREATE TRIGGER audit_sales_target_segment
  AFTER INSERT OR UPDATE ON public.sales_target_segments
  FOR EACH ROW EXECUTE FUNCTION public.record_sales_target_segment_change();

REVOKE ALL ON public.sales_target_segments FROM PUBLIC;
REVOKE ALL ON public.sales_target_segment_history FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.prepare_sales_target_segment_update() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.record_sales_target_segment_change() FROM PUBLIC;

-- As roles anon/authenticated existem no Supabase, mas não no PGlite local.
-- A revogação explícita protege estas tabelas mesmo se default privileges de
-- outro proprietário concederem privilégios no schema public.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON public.sales_target_segments FROM anon';
    EXECUTE 'REVOKE ALL ON public.sales_target_segment_history FROM anon';
    EXECUTE 'REVOKE EXECUTE ON FUNCTION public.prepare_sales_target_segment_update() FROM anon';
    EXECUTE 'REVOKE EXECUTE ON FUNCTION public.record_sales_target_segment_change() FROM anon';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON public.sales_target_segments FROM authenticated';
    EXECUTE 'REVOKE ALL ON public.sales_target_segment_history FROM authenticated';
    EXECUTE 'REVOKE EXECUTE ON FUNCTION public.prepare_sales_target_segment_update() FROM authenticated';
    EXECUTE 'REVOKE EXECUTE ON FUNCTION public.record_sales_target_segment_change() FROM authenticated';
  END IF;
END;
$$;
