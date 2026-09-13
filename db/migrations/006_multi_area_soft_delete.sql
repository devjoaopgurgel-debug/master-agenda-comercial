ALTER TABLE profiles
  ADD COLUMN archived_at timestamptz,
  ADD COLUMN archived_by uuid REFERENCES profiles(id);

ALTER TABLE profiles DROP CONSTRAINT IF EXISTS profiles_status_check;
ALTER TABLE profiles ADD CONSTRAINT profiles_status_check
  CHECK(status IN ('CONVITE_PENDENTE','ATIVO','BLOQUEADO','DESATIVADO','ARQUIVADO'));

CREATE TABLE profile_commercial_areas (
  profile_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  area text NOT NULL CHECK(area IN ('FORMATURA','BATIZADO','CASAMENTO','CORPORATIVO','ANIVERSARIO')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(profile_id, area)
);

INSERT INTO profile_commercial_areas(profile_id,area)
SELECT id,commercial_area FROM profiles
WHERE role='VENDEDOR' AND commercial_area IS NOT NULL
ON CONFLICT DO NOTHING;

CREATE FUNCTION sync_legacy_commercial_area() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF NEW.role='VENDEDOR' AND NEW.commercial_area IS NOT NULL THEN
    INSERT INTO profile_commercial_areas(profile_id,area)
      VALUES(NEW.id,NEW.commercial_area) ON CONFLICT DO NOTHING;
  ELSIF NEW.role='ADMIN' THEN
    DELETE FROM profile_commercial_areas WHERE profile_id=NEW.id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sync_profile_legacy_area
  AFTER INSERT OR UPDATE OF commercial_area,role ON profiles
  FOR EACH ROW EXECUTE FUNCTION sync_legacy_commercial_area();
REVOKE ALL ON FUNCTION sync_legacy_commercial_area() FROM PUBLIC;

CREATE INDEX profile_commercial_areas_area ON profile_commercial_areas(area,profile_id);
ALTER TABLE profile_commercial_areas ENABLE ROW LEVEL SECURITY;
ALTER TABLE profile_commercial_areas FORCE ROW LEVEL SECURITY;
CREATE POLICY profile_commercial_area_read ON profile_commercial_areas FOR SELECT TO master_app
  USING(master_admin() OR profile_id=master_user());
GRANT SELECT ON profile_commercial_areas TO master_app;

CREATE FUNCTION master_has_area(category_name text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
  SELECT EXISTS(
    SELECT 1 FROM profile_commercial_areas
    WHERE profile_id=master_user()
      AND area=CASE category_name
        WHEN 'Formatura' THEN 'FORMATURA'
        WHEN 'Batizado' THEN 'BATIZADO'
        WHEN 'Casamento' THEN 'CASAMENTO'
        WHEN 'Corporativo' THEN 'CORPORATIVO'
        WHEN 'Aniversário' THEN 'ANIVERSARIO'
      END
  )
$$;
REVOKE ALL ON FUNCTION master_has_area(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION master_has_area(text) TO master_app;

ALTER TABLE appointments
  ADD COLUMN deleted_at timestamptz,
  ADD COLUMN deleted_by uuid REFERENCES profiles(id),
  ADD COLUMN deletion_reason text NOT NULL DEFAULT '';

ALTER TABLE appointments ADD CONSTRAINT valid_soft_delete CHECK(
  (deleted_at IS NULL AND deleted_by IS NULL AND deletion_reason='')
  OR
  (deleted_at IS NOT NULL AND deleted_by IS NOT NULL
    AND (opportunity_stage<>'GANHO' OR length(trim(deletion_reason))>0))
);
CREATE INDEX appointments_active_time ON appointments(starts_at,owner_id) WHERE deleted_at IS NULL;
CREATE INDEX appointments_deleted ON appointments(deleted_at DESC) WHERE deleted_at IS NOT NULL;

DROP POLICY appointment_read ON appointments;
DROP POLICY appointment_insert ON appointments;
DROP POLICY appointment_update ON appointments;
CREATE POLICY appointment_read ON appointments FOR SELECT TO master_app
  USING(master_admin() OR (owner_id=master_user() AND master_has_area(category)
    AND (deleted_at IS NULL OR deleted_by=master_user())));
CREATE POLICY appointment_insert ON appointments FOR INSERT TO master_app
  WITH CHECK(master_admin() OR (owner_id=master_user() AND master_has_area(category) AND deleted_at IS NULL));
CREATE POLICY appointment_update ON appointments FOR UPDATE TO master_app
  USING(master_admin() OR (deleted_at IS NULL AND owner_id=master_user() AND master_has_area(category)))
  WITH CHECK(master_admin() OR (
    owner_id=master_user() AND master_has_area(category)
    AND (deleted_at IS NULL OR (deleted_by=master_user() AND coalesce(opportunity_stage,'') NOT IN ('GANHO','PERDA')))
  ));

CREATE FUNCTION enforce_opportunity_assignment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE expected_area text;
BEGIN
  IF NOT NEW.is_opportunity THEN RETURN NEW; END IF;
  expected_area:=CASE NEW.category
    WHEN 'Formatura' THEN 'FORMATURA'
    WHEN 'Batizado' THEN 'BATIZADO'
    WHEN 'Casamento' THEN 'CASAMENTO'
    WHEN 'Corporativo' THEN 'CORPORATIVO'
    WHEN 'Aniversário' THEN 'ANIVERSARIO'
  END;
  IF expected_area IS NULL THEN
    RAISE EXCEPTION 'Oportunidade exige uma área comercial real.' USING ERRCODE='23514',CONSTRAINT='opportunity_real_area';
  END IF;
  IF NOT EXISTS(
    SELECT 1 FROM profiles p
    JOIN profile_commercial_areas pa ON pa.profile_id=p.id AND pa.area=expected_area
    WHERE p.id=NEW.owner_id AND p.role='VENDEDOR' AND p.active AND p.status='ATIVO'
  ) THEN
    RAISE EXCEPTION 'Oportunidade exige vendedor ativo autorizado para a área.' USING ERRCODE='23514',CONSTRAINT='opportunity_seller_area';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER validate_opportunity_assignment
  BEFORE INSERT OR UPDATE OF is_opportunity,owner_id,category ON appointments
  FOR EACH ROW EXECUTE FUNCTION enforce_opportunity_assignment();
REVOKE ALL ON FUNCTION enforce_opportunity_assignment() FROM PUBLIC;

CREATE OR REPLACE FUNCTION record_appointment_change() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE actor uuid; actor_label text; diffs jsonb:='{}'; field text; before_row jsonb; action_label text;
BEGIN
 actor:=master_user(); SELECT name INTO actor_label FROM profiles WHERE id=actor;
 IF TG_OP='UPDATE' THEN
   before_row:=to_jsonb(OLD);
   FOR field IN SELECT jsonb_object_keys(to_jsonb(NEW)) LOOP
     IF field NOT IN ('updated_at','version','google_event_id') AND before_row->field IS DISTINCT FROM to_jsonb(NEW)->field THEN diffs:=diffs||jsonb_build_object(field,jsonb_build_object('before',before_row->field,'after',to_jsonb(NEW)->field)); END IF;
   END LOOP;
   IF diffs='{}'::jsonb THEN RETURN NEW; END IF;
 END IF;
 action_label:=CASE
   WHEN TG_OP='INSERT' THEN 'Criou o compromisso'
   WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN 'Excluiu o compromisso'
   WHEN OLD.owner_id IS DISTINCT FROM NEW.owner_id THEN 'Reatribuiu o compromisso'
   ELSE 'Atualizou o compromisso'
 END;
 INSERT INTO appointment_history(appointment_id,actor_id,actor_name,action,changes) VALUES(NEW.id,actor,coalesce(actor_label,'Sistema'),action_label,diffs);
 IF TG_OP='UPDATE' AND OLD.owner_id<>NEW.owner_id THEN
   INSERT INTO integration_jobs(appointment_id,user_id,version,action) VALUES(OLD.id,OLD.owner_id,NEW.version,'delete') ON CONFLICT DO NOTHING;
 END IF;
 IF NEW.deleted_at IS NULL THEN
   INSERT INTO integration_jobs(appointment_id,user_id,version) VALUES(NEW.id,NEW.owner_id,NEW.version) ON CONFLICT DO NOTHING;
 END IF;
 RETURN NEW;
END $$;

GRANT SELECT(archived_at,archived_by) ON profiles TO master_app;
