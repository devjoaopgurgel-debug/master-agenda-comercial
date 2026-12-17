DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='master_mcp_runtime') THEN
    CREATE ROLE master_mcp_runtime NOLOGIN;
  END IF;
END
$$;

CREATE TABLE master_internal.mcp_oauth_attempts (
  connection_id uuid PRIMARY KEY REFERENCES master_internal.integration_connections(id),
  actor_id uuid NOT NULL REFERENCES public.profiles(id),
  session_hash text NOT NULL CHECK (session_hash ~ '^[a-f0-9]{64}$'),
  state_hash text NOT NULL UNIQUE CHECK (state_hash ~ '^[a-f0-9]{64}$'),
  verifier jsonb NOT NULL CHECK (jsonb_typeof(verifier)='object'),
  expires_at timestamptz NOT NULL,
  consumed boolean NOT NULL DEFAULT false
);

CREATE TABLE master_internal.mcp_credentials (
  connection_id uuid PRIMARY KEY REFERENCES master_internal.integration_connections(id),
  ciphertext jsonb,
  expires_at timestamptz,
  status text NOT NULL CHECK (status IN ('AUTORIZADA','REAUTENTICACAO','DESCONECTADA_LOCAL')),
  refresh_id uuid,
  refresh_until timestamptz,
  CHECK ((status='AUTORIZADA')=(ciphertext IS NOT NULL)),
  CHECK ((ciphertext IS NULL)=(expires_at IS NULL)),
  CHECK (ciphertext IS NULL OR jsonb_typeof(ciphertext)='object'),
  CHECK ((refresh_id IS NULL)=(refresh_until IS NULL)),
  CHECK (refresh_id IS NULL OR status='AUTORIZADA')
);

CREATE TABLE master_internal.mcp_authorization_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES master_internal.integration_connections(id),
  actor_id uuid REFERENCES public.profiles(id),
  event text NOT NULL CHECK (event IN (
    'INICIO','CANCELADA','CALLBACK_INVALIDO','AUTORIZADA_SIMULACAO','FALHA_AUTORIZACAO',
    'RENOVADA_SIMULACAO','FALHA_RENOVACAO','DESCONECTADA_LOCAL','FERRAMENTA_BLOQUEADA',
    'CONFIGURACAO_PREPARADA','ACESSO_NEGADO'
  )),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((event='ACESSO_NEGADO')=(actor_id IS NULL))
);
CREATE INDEX mcp_audit_timeline ON master_internal.mcp_authorization_audit(connection_id, recorded_at DESC);

ALTER TABLE master_internal.mcp_oauth_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE master_internal.mcp_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE master_internal.mcp_authorization_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON master_internal.mcp_oauth_attempts, master_internal.mcp_credentials,
  master_internal.mcp_authorization_audit FROM PUBLIC, master_app, master_identity_runtime;
DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON master_internal.mcp_oauth_attempts, master_internal.mcp_credentials, master_internal.mcp_authorization_audit FROM %I',role_name);
    END IF;
  END LOOP;
END
$$;
GRANT USAGE ON SCHEMA master_internal, public TO master_mcp_runtime;
GRANT EXECUTE ON FUNCTION master_internal.current_special_access() TO master_mcp_runtime;
GRANT EXECUTE ON FUNCTION public.master_user() TO master_mcp_runtime;
GRANT SELECT(id,provider,company_id,enabled) ON master_internal.integration_connections TO master_mcp_runtime;
CREATE POLICY mcp_scope_connection ON master_internal.integration_connections FOR SELECT TO master_mcp_runtime
  USING (provider='BOTCONVERSA' AND company_id='210917' AND NOT enabled
    AND master_internal.current_special_access()='TECHNICAL_OWNER');
GRANT SELECT,INSERT,UPDATE,DELETE ON master_internal.mcp_oauth_attempts TO master_mcp_runtime;
GRANT SELECT,INSERT,UPDATE ON master_internal.mcp_credentials TO master_mcp_runtime;
GRANT INSERT ON master_internal.mcp_authorization_audit TO master_mcp_runtime;
CREATE POLICY mcp_attempt_context ON master_internal.mcp_oauth_attempts TO master_mcp_runtime
  USING (master_internal.current_special_access()='TECHNICAL_OWNER' AND actor_id=public.master_user()
    AND EXISTS (SELECT 1 FROM master_internal.integration_connections c WHERE c.id=connection_id))
  WITH CHECK (master_internal.current_special_access()='TECHNICAL_OWNER' AND actor_id=public.master_user()
    AND EXISTS (SELECT 1 FROM master_internal.integration_connections c WHERE c.id=connection_id));
CREATE POLICY mcp_credential_context ON master_internal.mcp_credentials TO master_mcp_runtime
  USING (EXISTS (SELECT 1 FROM master_internal.integration_connections c WHERE c.id=connection_id))
  WITH CHECK (EXISTS (SELECT 1 FROM master_internal.integration_connections c WHERE c.id=connection_id));
CREATE POLICY mcp_audit_append ON master_internal.mcp_authorization_audit FOR INSERT TO master_mcp_runtime
  WITH CHECK ((actor_id=public.master_user() AND EXISTS (
    SELECT 1 FROM master_internal.integration_connections c WHERE c.id=connection_id))
    OR (event='ACESSO_NEGADO' AND actor_id IS NULL));
