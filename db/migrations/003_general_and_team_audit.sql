INSERT INTO appointment_categories(name) VALUES('Geral') ON CONFLICT DO NOTHING;
CREATE TABLE team_history (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL REFERENCES profiles(id),actor_id uuid NOT NULL REFERENCES profiles(id),changes jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE team_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY team_history_admin ON team_history FOR SELECT TO master_app USING(master_admin());
GRANT SELECT ON team_history TO master_app;
CREATE INDEX team_history_user ON team_history(user_id,created_at DESC);
