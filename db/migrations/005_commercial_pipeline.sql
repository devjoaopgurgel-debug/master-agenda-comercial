ALTER TABLE appointments
  ADD COLUMN is_opportunity boolean NOT NULL DEFAULT false,
  ADD COLUMN opportunity_stage text CHECK(opportunity_stage IN ('PROSPECCAO','ORCAMENTO','NEGOCIACAO','GANHO','PERDA')),
  ADD COLUMN opportunity_value numeric(14,2) CHECK(opportunity_value IS NULL OR opportunity_value >= 0),
  ADD COLUMN opportunity_loss_reason text NOT NULL DEFAULT '',
  ADD COLUMN opportunity_closed_at timestamptz;

ALTER TABLE appointments ADD CONSTRAINT valid_opportunity
CHECK (
  (
    NOT is_opportunity
    AND opportunity_stage IS NULL
    AND opportunity_value IS NULL
    AND opportunity_loss_reason = ''
    AND opportunity_closed_at IS NULL
  )
  OR
  (
    is_opportunity
    AND opportunity_stage IS NOT NULL
    AND (opportunity_stage <> 'GANHO' OR opportunity_value > 0)
    AND (opportunity_stage <> 'PERDA' OR length(trim(opportunity_loss_reason)) > 0)
    AND (
      (opportunity_stage IN ('GANHO','PERDA') AND opportunity_closed_at IS NOT NULL)
      OR
      (opportunity_stage NOT IN ('GANHO','PERDA') AND opportunity_closed_at IS NULL)
    )
  )
);

CREATE INDEX appointments_pipeline_stage
  ON appointments(opportunity_stage, opportunity_closed_at DESC)
  WHERE is_opportunity;

CREATE TABLE sales_targets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id uuid NOT NULL REFERENCES profiles(id),
  year integer NOT NULL CHECK(year BETWEEN 2020 AND 2200),
  month integer NOT NULL CHECK(month BETWEEN 1 AND 12),
  amount numeric(14,2) NOT NULL CHECK(amount >= 0),
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL REFERENCES profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(seller_id, year, month)
);

CREATE INDEX sales_targets_period ON sales_targets(year, month, seller_id);

CREATE TABLE sales_target_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_id uuid NOT NULL REFERENCES sales_targets(id),
  seller_id uuid NOT NULL REFERENCES profiles(id),
  year integer NOT NULL,
  month integer NOT NULL,
  actor_id uuid REFERENCES profiles(id),
  actor_name text NOT NULL,
  changes jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX sales_target_history_target
  ON sales_target_history(target_id, created_at DESC);

ALTER TABLE sales_targets ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_targets FORCE ROW LEVEL SECURITY;
CREATE POLICY sales_target_read ON sales_targets FOR SELECT TO master_app
  USING(master_admin() OR seller_id = master_user());
CREATE POLICY sales_target_insert ON sales_targets FOR INSERT TO master_app
  WITH CHECK(master_admin());
CREATE POLICY sales_target_update ON sales_targets FOR UPDATE TO master_app
  USING(master_admin()) WITH CHECK(master_admin());
GRANT SELECT, INSERT, UPDATE ON sales_targets TO master_app;

ALTER TABLE sales_target_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_target_history FORCE ROW LEVEL SECURITY;
CREATE POLICY sales_target_history_read ON sales_target_history FOR SELECT TO master_app
  USING(master_admin() OR seller_id = master_user());
GRANT SELECT ON sales_target_history TO master_app;

CREATE FUNCTION prepare_sales_target_update() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.amount IS DISTINCT FROM NEW.amount THEN
    NEW.version := OLD.version + 1;
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER prepare_sales_target
  BEFORE UPDATE ON sales_targets
  FOR EACH ROW EXECUTE FUNCTION prepare_sales_target_update();

CREATE FUNCTION record_sales_target_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE actor uuid; actor_label text; diffs jsonb := '{}';
BEGIN
  IF TG_OP='UPDATE' AND OLD.amount IS NOT DISTINCT FROM NEW.amount THEN RETURN NEW; END IF;
  actor := master_user();
  SELECT name INTO actor_label FROM profiles WHERE id=actor;
  diffs := jsonb_build_object(
    'amount',
    jsonb_build_object('before', CASE WHEN TG_OP='UPDATE' THEN to_jsonb(OLD.amount) ELSE NULL END, 'after', to_jsonb(NEW.amount))
  );
  INSERT INTO sales_target_history(target_id,seller_id,year,month,actor_id,actor_name,changes)
    VALUES(NEW.id,NEW.seller_id,NEW.year,NEW.month,actor,coalesce(actor_label,'Sistema'),diffs);
  RETURN NEW;
END $$;

CREATE TRIGGER audit_sales_target
  AFTER INSERT OR UPDATE ON sales_targets
  FOR EACH ROW EXECUTE FUNCTION record_sales_target_change();
REVOKE ALL ON FUNCTION prepare_sales_target_update() FROM PUBLIC;
REVOKE ALL ON FUNCTION record_sales_target_change() FROM PUBLIC;
