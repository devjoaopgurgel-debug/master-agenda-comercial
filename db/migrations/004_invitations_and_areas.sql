ALTER TABLE profiles ADD COLUMN phone text NOT NULL DEFAULT '';
ALTER TABLE profiles ADD COLUMN commercial_area text CHECK(commercial_area IN ('FORMATURA','BATIZADO','CASAMENTO','CORPORATIVO','ANIVERSARIO'));
ALTER TABLE profiles ADD COLUMN status text NOT NULL DEFAULT 'ATIVO' CHECK(status IN ('CONVITE_PENDENTE','ATIVO','BLOQUEADO','DESATIVADO'));
ALTER TABLE profiles ADD COLUMN last_login_at timestamptz;
UPDATE profiles SET status='DESATIVADO' WHERE NOT active;
-- Preserve all appointments; legacy accounts without an assigned area require admin review.
UPDATE profiles SET commercial_area=CASE lower(email) WHEN 'carlos@demo.master.local' THEN 'CASAMENTO' WHEN 'maria@demo.master.local' THEN 'FORMATURA' WHEN 'pedro@demo.master.local' THEN 'CORPORATIVO' END WHERE role='VENDEDOR';
UPDATE profiles SET status='DESATIVADO',active=false WHERE role='VENDEDOR' AND commercial_area IS NULL;
ALTER TABLE profiles ADD CONSTRAINT active_vendor_area CHECK(role<>'VENDEDOR' OR status='DESATIVADO' OR commercial_area IS NOT NULL);
ALTER TABLE profiles ADD CONSTRAINT account_active_status CHECK(active=(status='ATIVO'));
CREATE TABLE admin_access_guard(id boolean PRIMARY KEY DEFAULT true CHECK(id),revision bigint NOT NULL DEFAULT 0);
INSERT INTO admin_access_guard DEFAULT VALUES;
CREATE FUNCTION protect_last_admin() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF OLD.role='ADMIN' AND OLD.active AND (TG_OP='DELETE' OR NEW.role<>'ADMIN' OR NOT NEW.active) THEN
  UPDATE admin_access_guard SET revision=revision+1 WHERE id;
  IF NOT EXISTS(SELECT 1 FROM profiles WHERE role='ADMIN' AND active AND id<>OLD.id) THEN RAISE EXCEPTION 'O último ADMIN ativo deve ser preservado.' USING ERRCODE='23514',CONSTRAINT='last_active_admin'; END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER last_admin BEFORE UPDATE OR DELETE ON profiles FOR EACH ROW EXECUTE FUNCTION protect_last_admin();
REVOKE ALL ON FUNCTION protect_last_admin() FROM PUBLIC;
CREATE TABLE invitations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL UNIQUE REFERENCES profiles(id),created_by uuid NOT NULL REFERENCES profiles(id),token_hash text UNIQUE,state text NOT NULL DEFAULT 'PENDENTE' CHECK(state IN('PENDENTE','ACEITO','CANCELADO')),expires_at timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),sent_at timestamptz NOT NULL DEFAULT now(),accepted_at timestamptz);
ALTER TABLE invitations ENABLE ROW LEVEL SECURITY;
CREATE POLICY invitation_admin ON invitations FOR SELECT TO master_app USING(master_admin());
GRANT SELECT(id,user_id,created_by,state,expires_at,created_at,sent_at,accepted_at) ON invitations TO master_app;
GRANT SELECT(phone,commercial_area,status,last_login_at) ON profiles TO master_app;
CREATE OR REPLACE FUNCTION master_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$SELECT EXISTS(SELECT 1 FROM profiles WHERE id=master_user() AND role='ADMIN' AND active AND status='ATIVO')$$;
CREATE FUNCTION master_category() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$SELECT CASE commercial_area WHEN 'FORMATURA' THEN 'Formatura' WHEN 'BATIZADO' THEN 'Batizado' WHEN 'CASAMENTO' THEN 'Casamento' WHEN 'CORPORATIVO' THEN 'Corporativo' WHEN 'ANIVERSARIO' THEN 'Aniversário' END FROM profiles WHERE id=master_user() AND active AND status='ATIVO'$$;
DROP POLICY appointment_read ON appointments;
DROP POLICY appointment_insert ON appointments;
DROP POLICY appointment_update ON appointments;
CREATE POLICY appointment_read ON appointments FOR SELECT TO master_app USING(master_admin() OR (owner_id=master_user() AND category=master_category()));
CREATE POLICY appointment_insert ON appointments FOR INSERT TO master_app WITH CHECK(master_admin() OR (owner_id=master_user() AND category=master_category()));
CREATE POLICY appointment_update ON appointments FOR UPDATE TO master_app USING(master_admin() OR (owner_id=master_user() AND category=master_category())) WITH CHECK(master_admin() OR (owner_id=master_user() AND category=master_category()));
DROP POLICY notification_read ON notifications;
CREATE POLICY notification_read ON notifications FOR SELECT TO master_app USING(user_id=master_user() AND (appointment_id IS NULL OR EXISTS(SELECT 1 FROM appointments WHERE id=appointment_id)));
