CREATE SCHEMA master_leads;
REVOKE ALL ON SCHEMA master_leads FROM PUBLIC, master_app, master_identity_runtime;

CREATE TABLE master_internal.integration_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL CHECK (provider = 'BOTCONVERSA'),
  company_id text NOT NULL CHECK (company_id ~ '^[1-9][0-9]{0,19}$'),
  authorization_mode text NOT NULL DEFAULT 'SOMENTE_LEITURA'
    CHECK (authorization_mode = 'SOMENTE_LEITURA'),
  connection_status text NOT NULL DEFAULT 'NAO_CONFIGURADA'
    CHECK (connection_status IN (
      'NAO_CONFIGURADA', 'AGUARDANDO_HOMOLOGACAO', 'OPERACIONAL',
      'PAUSADA', 'REAUTENTICACAO_NECESSARIA', 'DESCONECTADA', 'DESABILITADA_SEGURANCA'
    )),
  enabled boolean NOT NULL DEFAULT false,
  source_approved_at timestamptz,
  source_approved_by uuid REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, company_id),
  UNIQUE (id, company_id),
  CHECK ((source_approved_at IS NULL) = (source_approved_by IS NULL)),
  CHECK (NOT enabled OR (connection_status = 'OPERACIONAL' AND source_approved_at IS NOT NULL))
);

CREATE TABLE master_internal.integration_user_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES master_internal.integration_connections(id),
  external_responsible_id varchar(128) NOT NULL CHECK (btrim(external_responsible_id) <> ''),
  profile_id uuid NOT NULL REFERENCES public.profiles(id),
  linked_by uuid NOT NULL REFERENCES public.profiles(id),
  linked_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz CHECK (ended_at >= linked_at)
);

CREATE UNIQUE INDEX integration_mapping_external_active ON master_internal.integration_user_mappings
  (connection_id, external_responsible_id) WHERE ended_at IS NULL;
CREATE UNIQUE INDEX integration_mapping_profile_active ON master_internal.integration_user_mappings
  (connection_id, profile_id) WHERE ended_at IS NULL;

CREATE TABLE master_leads.commercial_leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL,
  company_id text NOT NULL,
  demand_key varchar(160) NOT NULL CHECK (btrim(demand_key) <> ''),
  external_contact_id varchar(128) NOT NULL CHECK (btrim(external_contact_id) <> ''),
  external_chat_id varchar(128) CHECK (btrim(external_chat_id) <> ''),
  display_name varchar(160) CHECK (btrim(display_name) <> ''),
  segment text CHECK (segment IN ('FORMATURA', 'CASAMENTO', 'BATIZADO', 'CORPORATIVO', 'ANIVERSARIO')),
  services text[] NOT NULL DEFAULT '{}' CHECK (
    cardinality(services) <= 4 AND array_position(services, NULL) IS NULL
      AND services <@ ARRAY['BUFFET', 'LOCACAO', 'FOTOGRAFIA', 'OUTRO']
  ),
  event_date date,
  captured_at timestamptz NOT NULL DEFAULT now(),
  case_status text NOT NULL DEFAULT 'DESCONHECIDO' CHECK (case_status IN ('DESCONHECIDO', 'ABERTO', 'ENCERRADO')),
  responsibility text NOT NULL DEFAULT 'AGUARDANDO_CONFIRMACAO' CHECK (
    responsibility IN ('AGUARDANDO_CONFIRMACAO', 'SUPERVISAO', 'VENDEDOR', 'OUTRO_SETOR', 'DESCONHECIDO')
  ),
  responsible_user_id uuid REFERENCES public.profiles(id),
  self_service boolean NOT NULL DEFAULT false,
  information_status text NOT NULL DEFAULT 'AGUARDANDO_CONFIRMACAO'
    CHECK (information_status IN ('AGUARDANDO_CONFIRMACAO', 'CONFIRMADA', 'DESATUALIZADA')),
  last_observed_at timestamptz,
  FOREIGN KEY (connection_id, company_id) REFERENCES master_internal.integration_connections(id, company_id),
  UNIQUE (connection_id, demand_key),
  CHECK ((responsibility IN ('SUPERVISAO', 'VENDEDOR')) = (responsible_user_id IS NOT NULL)),
  CHECK (NOT self_service OR (case_status = 'ABERTO' AND responsibility = 'SUPERVISAO')),
  CHECK (information_status <> 'CONFIRMADA' OR last_observed_at IS NOT NULL)
);

CREATE INDEX commercial_leads_queue ON master_leads.commercial_leads
  (connection_id, case_status, responsibility, captured_at DESC);
CREATE INDEX commercial_leads_responsible ON master_leads.commercial_leads
  (responsible_user_id, captured_at DESC) WHERE responsible_user_id IS NOT NULL;

CREATE TABLE master_leads.lead_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id uuid NOT NULL REFERENCES master_leads.commercial_leads(id),
  source text NOT NULL CHECK (source IN ('CAPTACAO', 'EVENTO_ORIGEM', 'OBSERVACAO', 'CLASSIFICACAO_LOCAL')),
  event_key varchar(160) NOT NULL CHECK (btrim(event_key) <> ''),
  event_type text NOT NULL CHECK (event_type IN (
    'CAPTADO', 'ATRIBUICAO_CONFIRMADA', 'DISTRIBUIDO', 'REDISTRIBUIDO',
    'RETORNO_SUPERVISAO', 'ATENDIMENTO_PROPRIO', 'RETORNO_PENDENCIA',
    'ENCAMINHADO_OUTRO_SETOR', 'RESPONSAVEL_DESCONHECIDO', 'ENCERRADO', 'REABERTO'
  )),
  occurred_at timestamptz,
  observed_at timestamptz NOT NULL DEFAULT now(),
  previous_responsible_id uuid REFERENCES public.profiles(id),
  next_responsible_id uuid REFERENCES public.profiles(id),
  actor_user_id uuid REFERENCES public.profiles(id),
  external_actor_id varchar(128) CHECK (btrim(external_actor_id) <> ''),
  UNIQUE (lead_id, source, event_key),
  CHECK (source <> 'OBSERVACAO' OR (occurred_at IS NULL AND actor_user_id IS NULL AND external_actor_id IS NULL)),
  CHECK ((source = 'CAPTACAO') = (event_type = 'CAPTADO')),
  CHECK ((source = 'CLASSIFICACAO_LOCAL') = (event_type IN ('ATENDIMENTO_PROPRIO', 'RETORNO_PENDENCIA'))),
  CHECK (source <> 'CLASSIFICACAO_LOCAL' OR (actor_user_id IS NOT NULL AND external_actor_id IS NULL AND occurred_at IS NOT NULL))
);

CREATE INDEX lead_events_timeline ON master_leads.lead_events (lead_id, observed_at DESC, id);

CREATE TABLE master_internal.integration_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES master_internal.integration_connections(id),
  actor_id uuid NOT NULL REFERENCES public.profiles(id),
  action text NOT NULL CHECK (action IN (
    'CONFIGURACAO_ALTERADA', 'FONTE_APROVADA', 'FONTE_DESABILITADA',
    'MAPEAMENTO_CRIADO', 'MAPEAMENTO_ENCERRADO'
  )),
  recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX integration_audit_timeline ON master_internal.integration_audit_log (connection_id, recorded_at DESC, id);

ALTER TABLE master_internal.integration_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE master_internal.integration_user_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE master_internal.integration_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE master_leads.commercial_leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE master_leads.lead_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON master_internal.integration_connections, master_internal.integration_user_mappings,
  master_internal.integration_audit_log, master_leads.commercial_leads, master_leads.lead_events
  FROM PUBLIC, master_app, master_identity_runtime;
DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('REVOKE ALL ON SCHEMA master_leads FROM %I', role_name);
      EXECUTE format(
        'REVOKE ALL ON master_internal.integration_connections, master_internal.integration_user_mappings, master_internal.integration_audit_log, master_leads.commercial_leads, master_leads.lead_events FROM %I',
        role_name
      );
    END IF;
  END LOOP;
END;
$$;

GRANT USAGE ON SCHEMA master_leads TO master_app;
GRANT SELECT ON master_leads.commercial_leads, master_leads.lead_events TO master_app;
CREATE POLICY commercial_leads_read ON master_leads.commercial_leads FOR SELECT TO master_app
  USING (master_internal.current_special_access() IN ('TECHNICAL_OWNER', 'LEAD_SUPERVISOR'));
CREATE POLICY lead_events_read ON master_leads.lead_events FOR SELECT TO master_app
  USING (master_internal.current_special_access() IN ('TECHNICAL_OWNER', 'LEAD_SUPERVISOR'));
