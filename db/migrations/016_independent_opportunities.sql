-- Execute once, transactionally, using the controlled migration runner.
-- No backfill, deletion or change to existing commercial values/history.
-- Shared storage is retained for compatibility with reports, RLS and audits.
ALTER TABLE public.appointments
  ADD COLUMN record_kind text NOT NULL DEFAULT 'APPOINTMENT'
    CHECK (record_kind IN ('APPOINTMENT','OPPORTUNITY')),
  ADD COLUMN opportunity_id uuid REFERENCES public.appointments(id),
  ADD COLUMN agenda_archived_at timestamptz,
  ADD COLUMN agenda_archived_by uuid REFERENCES public.profiles(id),
  ADD COLUMN agenda_archive_reason text NOT NULL DEFAULT '',
  ALTER COLUMN starts_at DROP NOT NULL,
  ALTER COLUMN ends_at DROP NOT NULL;

ALTER TABLE public.appointments ADD CONSTRAINT independent_record_shape CHECK (
  (record_kind='APPOINTMENT' AND starts_at IS NOT NULL AND ends_at IS NOT NULL)
  OR (record_kind='OPPORTUNITY' AND is_opportunity AND starts_at IS NULL
      AND ends_at IS NULL AND opportunity_id IS NULL AND reminder_minutes='{}'::integer[])
);
ALTER TABLE public.appointments ADD CONSTRAINT opportunity_link_shape CHECK (
  opportunity_id IS NULL OR (record_kind='APPOINTMENT' AND NOT is_opportunity AND opportunity_id<>id)
);
CREATE INDEX appointments_opportunity_link ON public.appointments(opportunity_id)
  WHERE opportunity_id IS NOT NULL;
CREATE INDEX appointments_independent_pipeline ON public.appointments(owner_id,opportunity_stage)
  WHERE record_kind='OPPORTUNITY' AND deleted_at IS NULL;

CREATE FUNCTION public.validate_optional_opportunity_link() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='UPDATE' AND NEW.record_kind IS DISTINCT FROM OLD.record_kind THEN
    RAISE EXCEPTION 'O tipo de registro é imutável.' USING ERRCODE='23514';
  END IF;
  IF NEW.opportunity_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.appointments o
    WHERE o.id=NEW.opportunity_id AND o.is_opportunity AND o.deleted_at IS NULL
      AND o.owner_id=NEW.owner_id AND o.category=NEW.category
  ) THEN
    RAISE EXCEPTION 'Vínculo exige oportunidade acessível do mesmo responsável e área.' USING ERRCODE='23514';
  END IF;
  IF TG_OP='UPDATE' AND EXISTS (
    SELECT 1 FROM public.appointments a WHERE a.opportunity_id=NEW.id
      AND a.deleted_at IS NULL AND (NOT NEW.is_opportunity OR NEW.deleted_at IS NOT NULL
        OR a.owner_id<>NEW.owner_id OR a.category<>NEW.category)
  ) THEN
    RAISE EXCEPTION 'Reveja os compromissos vinculados antes de alterar o responsável ou área da oportunidade.' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER validate_optional_opportunity_link
  AFTER INSERT OR UPDATE ON public.appointments DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.validate_optional_opportunity_link();
REVOKE ALL ON FUNCTION public.validate_optional_opportunity_link() FROM PUBLIC;

-- Existing table RLS, column grants, soft deletion and audit trigger also cover
-- these columns/rows. No new exposed table or privileged callable API is added.
-- Rollback: roll back application code first; retain these additive columns and
-- standalone rows. Removing them would lose new links and is intentionally not automated.
