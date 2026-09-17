-- Arquivamento lógico das metas segmentadas. Nenhuma meta ou histórico
-- existente é removido ou reescrito por esta migration.

ALTER TABLE public.sales_target_segments
  ADD COLUMN archived_at timestamptz,
  ADD COLUMN archived_by uuid REFERENCES public.profiles(id),
  ADD CONSTRAINT sales_target_segment_archive_shape CHECK (
    (archived_at IS NULL AND archived_by IS NULL)
    OR (archived_at IS NOT NULL AND archived_by IS NOT NULL)
  );

CREATE INDEX sales_target_segments_active_period
  ON public.sales_target_segments(year, month, seller_id)
  WHERE archived_at IS NULL;

CREATE INDEX sales_target_segments_archived_by
  ON public.sales_target_segments(archived_by)
  WHERE archived_by IS NOT NULL;

ALTER TABLE public.sales_target_segment_history
  ADD COLUMN action text CHECK (
    action IN ('CRIACAO','ALTERACAO','ARQUIVAMENTO','REATIVACAO')
  );

-- A administração continua vendo o histórico completo. Vendedores veem
-- somente as próprias metas que permanecem ativas.
ALTER POLICY sales_target_segment_read
  ON public.sales_target_segments
  USING (
    public.master_admin()
    OR (
      seller_id = public.master_user()
      AND archived_at IS NULL
    )
  );

GRANT UPDATE (
  archived_at,
  archived_by
) ON public.sales_target_segments TO master_app;

CREATE OR REPLACE FUNCTION public.prepare_sales_target_segment_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD.archived_at IS NULL
     AND NEW.archived_at IS NOT NULL
     AND NEW.archived_by IS DISTINCT FROM public.master_user()
  THEN
    RAISE EXCEPTION 'archive actor must match current administrator';
  END IF;

  IF (OLD.archived_at IS NULL) = (NEW.archived_at IS NULL)
     AND (
       OLD.archived_at IS DISTINCT FROM NEW.archived_at
       OR OLD.archived_by IS DISTINCT FROM NEW.archived_by
     )
  THEN
    RAISE EXCEPTION 'archive metadata can only change during archive or reactivation';
  END IF;

  IF OLD.revenue_target IS DISTINCT FROM NEW.revenue_target
     OR OLD.adhesions_target IS DISTINCT FROM NEW.adhesions_target
     OR OLD.contracts_target IS DISTINCT FROM NEW.contracts_target
     OR OLD.archived_at IS DISTINCT FROM NEW.archived_at
     OR OLD.archived_by IS DISTINCT FROM NEW.archived_by
  THEN
    NEW.version := OLD.version + 1;
    NEW.updated_at := now();
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.record_sales_target_segment_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  actor uuid;
  actor_label text;
  change_action text;
  diffs jsonb := '{}';
BEGIN
  actor := public.master_user();
  SELECT name INTO actor_label FROM public.profiles WHERE id = actor;

  IF TG_OP = 'INSERT' THEN
    change_action := 'CRIACAO';
  ELSIF OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL THEN
    change_action := 'ARQUIVAMENTO';
  ELSIF OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL THEN
    change_action := 'REATIVACAO';
  ELSE
    change_action := 'ALTERACAO';
  END IF;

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

  IF TG_OP = 'UPDATE'
     AND OLD.archived_at IS DISTINCT FROM NEW.archived_at
  THEN
    diffs := diffs || jsonb_build_object(
      'archived_at',
      jsonb_build_object(
        'before', to_jsonb(OLD.archived_at),
        'after', to_jsonb(NEW.archived_at)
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
    changes,
    action
  ) VALUES (
    NEW.id,
    NEW.seller_id,
    NEW.year,
    NEW.month,
    NEW.segment,
    actor,
    coalesce(actor_label, 'Sistema'),
    diffs,
    change_action
  );

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.prepare_sales_target_segment_update() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.record_sales_target_segment_change() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE EXECUTE ON FUNCTION public.prepare_sales_target_segment_update() FROM anon';
    EXECUTE 'REVOKE EXECUTE ON FUNCTION public.record_sales_target_segment_change() FROM anon';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE EXECUTE ON FUNCTION public.prepare_sales_target_segment_update() FROM authenticated';
    EXECUTE 'REVOKE EXECUTE ON FUNCTION public.record_sales_target_segment_change() FROM authenticated';
  END IF;
END;
$$;
