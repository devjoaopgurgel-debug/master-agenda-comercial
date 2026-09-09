CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='master_app') THEN CREATE ROLE master_app NOLOGIN; END IF; END $$;
CREATE TABLE profiles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),name text NOT NULL,email text NOT NULL UNIQUE,password_hash text NOT NULL,role text NOT NULL CHECK(role IN ('ADMIN','VENDEDOR')),active boolean NOT NULL DEFAULT true,demo boolean NOT NULL DEFAULT false,created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE sessions(token_hash text PRIMARY KEY,user_id uuid NOT NULL REFERENCES profiles(id),expires_at timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX sessions_user ON sessions(user_id);
CREATE TABLE auth_attempts(key text PRIMARY KEY,count integer NOT NULL DEFAULT 0,expires_at timestamptz NOT NULL);
CREATE TABLE password_resets(token_hash text PRIMARY KEY,user_id uuid NOT NULL REFERENCES profiles(id),expires_at timestamptz NOT NULL,used_at timestamptz);
CREATE TABLE appointment_categories(name text PRIMARY KEY);
CREATE TABLE appointment_types(name text PRIMARY KEY);
INSERT INTO appointment_categories VALUES('Formatura'),('Batizado'),('Casamento'),('Corporativo'),('Aniversário');
INSERT INTO appointment_types VALUES('Visita'),('Reunião'),('Call'),('Tarefa'),('Outro');
CREATE TABLE appointments(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),client text NOT NULL CHECK(length(trim(client)) BETWEEN 2 AND 160),phone text NOT NULL DEFAULT '',category text NOT NULL REFERENCES appointment_categories(name),type text NOT NULL REFERENCES appointment_types(name),starts_at timestamptz NOT NULL,ends_at timestamptz NOT NULL,owner_id uuid NOT NULL REFERENCES profiles(id),location text NOT NULL DEFAULT '',link text NOT NULL DEFAULT '',notes text NOT NULL DEFAULT '',reminder_minutes integer[] NOT NULL DEFAULT '{30}',status text NOT NULL DEFAULT 'PENDENTE' CHECK(status IN('PENDENTE','REALIZADA','NAO_REALIZADA','CANCELADA')),reason text NOT NULL DEFAULT '',version integer NOT NULL DEFAULT 1,demo boolean NOT NULL DEFAULT false,google_event_id text,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT valid_time CHECK(ends_at>starts_at AND ends_at<=starts_at+interval '24 hours'),
 CONSTRAINT required_reason CHECK(status NOT IN('NAO_REALIZADA','CANCELADA') OR length(trim(reason))>0)
);
CREATE INDEX appointments_owner_time ON appointments(owner_id,starts_at,ends_at);
CREATE INDEX appointments_status_time ON appointments(status,starts_at);
CREATE INDEX appointments_category ON appointments(category);
CREATE TABLE appointment_history(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),appointment_id uuid NOT NULL REFERENCES appointments(id),actor_id uuid REFERENCES profiles(id),actor_name text NOT NULL,action text NOT NULL,changes jsonb NOT NULL DEFAULT '{}',created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX history_appointment ON appointment_history(appointment_id,created_at DESC);
CREATE TABLE notifications(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL REFERENCES profiles(id),appointment_id uuid REFERENCES appointments(id),title text NOT NULL,body text NOT NULL,read_at timestamptz,created_at timestamptz NOT NULL DEFAULT now(),unique_key text UNIQUE);
CREATE INDEX notifications_user ON notifications(user_id,created_at DESC);
CREATE TABLE google_connections(user_id uuid PRIMARY KEY REFERENCES profiles(id),encrypted_tokens text NOT NULL,calendar_id text NOT NULL DEFAULT 'primary',connected_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE oauth_states(state_hash text PRIMARY KEY,user_id uuid NOT NULL REFERENCES profiles(id),verifier text NOT NULL,expires_at timestamptz NOT NULL);
CREATE TABLE integration_jobs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),appointment_id uuid NOT NULL REFERENCES appointments(id),user_id uuid NOT NULL REFERENCES profiles(id),action text NOT NULL DEFAULT 'sync',version integer NOT NULL,attempts integer NOT NULL DEFAULT 0,available_at timestamptz NOT NULL DEFAULT now(),locked_at timestamptz,completed_at timestamptz,last_error text,UNIQUE(appointment_id,user_id,version,action));
CREATE TABLE mail_outbox(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),recipient text NOT NULL,subject text NOT NULL,body text NOT NULL,attempts integer NOT NULL DEFAULT 0,available_at timestamptz NOT NULL DEFAULT now(),sent_at timestamptz,last_error text);
CREATE FUNCTION master_user() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('app.user_id',true),'')::uuid$$;
CREATE FUNCTION master_admin() RETURNS boolean LANGUAGE sql STABLE AS $$SELECT coalesce(current_setting('app.role',true)='ADMIN',false)$$;
ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY profile_read ON profiles FOR SELECT TO master_app USING(id=master_user() OR master_admin());
GRANT SELECT(id,name,email,role,active,demo,created_at) ON profiles TO master_app;
GRANT USAGE ON SCHEMA public TO master_app;
GRANT SELECT ON appointment_categories,appointment_types TO master_app;
ALTER TABLE appointments ENABLE ROW LEVEL SECURITY;
ALTER TABLE appointments FORCE ROW LEVEL SECURITY;
CREATE POLICY appointment_read ON appointments FOR SELECT TO master_app USING(owner_id=master_user() OR master_admin());
CREATE POLICY appointment_insert ON appointments FOR INSERT TO master_app WITH CHECK(owner_id=master_user() OR master_admin());
CREATE POLICY appointment_update ON appointments FOR UPDATE TO master_app USING(owner_id=master_user() OR master_admin()) WITH CHECK(owner_id=master_user() OR master_admin());
GRANT SELECT,INSERT,UPDATE ON appointments TO master_app;
ALTER TABLE appointment_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY history_read ON appointment_history FOR SELECT TO master_app USING(EXISTS(SELECT 1 FROM appointments a WHERE a.id=appointment_id));
GRANT SELECT ON appointment_history TO master_app;
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
CREATE POLICY notification_read ON notifications FOR SELECT TO master_app USING(user_id=master_user());
CREATE POLICY notification_update ON notifications FOR UPDATE TO master_app USING(user_id=master_user()) WITH CHECK(user_id=master_user());
GRANT SELECT,UPDATE(read_at) ON notifications TO master_app;
CREATE FUNCTION record_appointment_change() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE actor uuid; actor_label text; diffs jsonb:='{}'; field text; before_row jsonb;
BEGIN
 actor:=master_user(); SELECT name INTO actor_label FROM profiles WHERE id=actor;
 IF TG_OP='UPDATE' THEN
   before_row:=to_jsonb(OLD);
   FOR field IN SELECT jsonb_object_keys(to_jsonb(NEW)) LOOP
     IF field NOT IN ('updated_at','version','google_event_id') AND before_row->field IS DISTINCT FROM to_jsonb(NEW)->field THEN diffs:=diffs||jsonb_build_object(field,jsonb_build_object('before',before_row->field,'after',to_jsonb(NEW)->field)); END IF;
   END LOOP;
   IF diffs='{}'::jsonb THEN RETURN NEW; END IF;
 END IF;
 INSERT INTO appointment_history(appointment_id,actor_id,actor_name,action,changes) VALUES(NEW.id,actor,coalesce(actor_label,'Sistema'),CASE WHEN TG_OP='INSERT' THEN 'Criou o compromisso' ELSE 'Atualizou o compromisso' END,diffs);
 IF TG_OP='UPDATE' AND OLD.owner_id<>NEW.owner_id THEN
   INSERT INTO integration_jobs(appointment_id,user_id,version,action) VALUES(OLD.id,OLD.owner_id,NEW.version,'delete') ON CONFLICT DO NOTHING;
 END IF;
 INSERT INTO integration_jobs(appointment_id,user_id,version) VALUES(NEW.id,NEW.owner_id,NEW.version) ON CONFLICT DO NOTHING;
 RETURN NEW;
END $$;
CREATE TRIGGER audit_appointment AFTER INSERT OR UPDATE ON appointments FOR EACH ROW EXECUTE FUNCTION record_appointment_change();
REVOKE ALL ON FUNCTION record_appointment_change() FROM PUBLIC;
