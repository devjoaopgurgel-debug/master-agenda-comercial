-- Independent, verified commercial history.
-- No automatic backfill from unverified legacy events.

CREATE TABLE master_leads.verified_commercial_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  lead_id uuid NOT NULL
    REFERENCES master_leads.commercial_leads(id),

  source_event_id uuid NOT NULL UNIQUE
    REFERENCES master_leads.lead_events(id),

  connection_id uuid NOT NULL,

  company_id text NOT NULL
    CHECK (company_id = '210917'),

  display_name varchar(160),

  segment text CHECK (
    segment IN (
      'FORMATURA', 'CASAMENTO', 'BATIZADO',
      'CORPORATIVO', 'ANIVERSARIO'
    )
  ),

  services text[] NOT NULL DEFAULT '{}' CHECK (
    cardinality(services) <= 4
    AND array_position(services, NULL) IS NULL
    AND services <@ ARRAY[
      'BUFFET', 'LOCACAO', 'FOTOGRAFIA', 'OUTRO'
    ]
  ),

  event_date date,

  source text NOT NULL CHECK (
    source IN (
      'CAPTACAO', 'EVENTO_ORIGEM',
      'OBSERVACAO', 'CLASSIFICACAO_LOCAL'
    )
  ),

  event_type text NOT NULL CHECK (
    event_type IN (
      'CAPTADO',
      'ATRIBUICAO_CONFIRMADA',
      'DISTRIBUIDO',
      'REDISTRIBUIDO',
      'RETORNO_SUPERVISAO',
      'ATENDIMENTO_PROPRIO',
      'RETORNO_PENDENCIA',
      'ENCAMINHADO_OUTRO_SETOR',
      'ENCERRADO',
      'REABERTO'
    )
  ),

  occurred_at timestamptz,
  observed_at timestamptz NOT NULL,

  previous_responsible_id uuid
    REFERENCES public.profiles(id),

  next_responsible_id uuid
    REFERENCES public.profiles(id),

  actor_user_id uuid
    REFERENCES public.profiles(id),

  scope_verified_at timestamptz NOT NULL,

  recorded_at timestamptz NOT NULL DEFAULT now(),

  FOREIGN KEY (connection_id, company_id)
    REFERENCES master_internal.integration_connections(id, company_id),

  CHECK (
    source <> 'OBSERVACAO'
    OR (
      occurred_at IS NULL
      AND actor_user_id IS NULL
    )
  ),

  CHECK (scope_verified_at <= recorded_at),
  CHECK (observed_at <= recorded_at),

  CHECK (
    occurred_at IS NULL
    OR occurred_at <= observed_at
  )
);

CREATE INDEX verified_history_lead_time
ON master_leads.verified_commercial_history (
  lead_id, observed_at DESC, id
);

CREATE INDEX verified_history_event_time
ON master_leads.verified_commercial_history (
  coalesce(occurred_at, observed_at), id
);

ALTER TABLE master_leads.verified_commercial_history
ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON master_leads.verified_commercial_history
FROM PUBLIC, master_app, master_identity_runtime,
     master_mcp_runtime;

DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY
    ARRAY['anon', 'authenticated', 'service_role']
  LOOP
    IF EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles
      WHERE rolname = role_name
    ) THEN
      EXECUTE format(
        'REVOKE ALL ON master_leads.verified_commercial_history FROM %I',
        role_name
      );
    END IF;
  END LOOP;
END;
$$;

-- No application read or write access is granted yet.
-- Access will be introduced through a restricted projection.


-- Ensure historical records reference the correct lead and event.

ALTER TABLE master_leads.commercial_leads
  ADD CONSTRAINT commercial_leads_history_identity
  UNIQUE (id, connection_id, company_id);

ALTER TABLE master_leads.lead_events
  ADD CONSTRAINT lead_events_history_identity
  UNIQUE (id, lead_id);

ALTER TABLE master_leads.verified_commercial_history
  ADD CONSTRAINT verified_history_lead_identity
  FOREIGN KEY (lead_id, connection_id, company_id)
  REFERENCES master_leads.commercial_leads
    (id, connection_id, company_id);

ALTER TABLE master_leads.verified_commercial_history
  ADD CONSTRAINT verified_history_event_identity
  FOREIGN KEY (source_event_id, lead_id)
  REFERENCES master_leads.lead_events (id, lead_id);

CREATE FUNCTION master_internal.protect_verified_history()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'Historico comercial protegido.'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER protect_verified_history
BEFORE UPDATE OR DELETE
ON master_leads.verified_commercial_history
FOR EACH ROW
EXECUTE FUNCTION master_internal.protect_verified_history();

REVOKE ALL ON FUNCTION
  master_internal.protect_verified_history()
FROM PUBLIC, master_app, master_identity_runtime,
     master_mcp_runtime;



-- Read-only access to previously verified commercial history.

CREATE POLICY verified_history_supervision_read
ON master_leads.verified_commercial_history
FOR SELECT TO master_app
USING (
  master_internal.current_special_access() IN (
    'TECHNICAL_OWNER',
    'LEAD_SUPERVISOR'
  )
  AND company_id = '210917'
  AND master_internal.lead_source_allowed(connection_id)
);

GRANT SELECT (
  id,
  lead_id,
  display_name,
  segment,
  services,
  event_date,
  source,
  event_type,
  occurred_at,
  observed_at,
  previous_responsible_id,
  next_responsible_id,
  actor_user_id,
  scope_verified_at
)
ON master_leads.verified_commercial_history
TO master_app;

CREATE VIEW master_leads.commercial_history_workspace
WITH (security_invoker = true)
AS
SELECT
  id,
  lead_id,
  display_name,
  segment,
  services,
  event_date,
  source,
  event_type,
  occurred_at,
  observed_at,
  coalesce(occurred_at, observed_at) AS event_at,
  source = 'EVENTO_ORIGEM'
    AND occurred_at IS NOT NULL AS confirmed,
  previous_responsible_id,
  next_responsible_id,
  actor_user_id,
  scope_verified_at
FROM master_leads.verified_commercial_history;

REVOKE ALL ON master_leads.commercial_history_workspace
FROM PUBLIC, master_app, master_identity_runtime,
     master_mcp_runtime;

DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY
    ARRAY['anon', 'authenticated', 'service_role']
  LOOP
    IF EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles
      WHERE rolname = role_name
    ) THEN
      EXECUTE format(
        'REVOKE ALL ON master_leads.commercial_history_workspace FROM %I',
        role_name
      );
    END IF;
  END LOOP;
END;
$$;

GRANT SELECT ON master_leads.commercial_history_workspace
TO master_app;

-- Preserve historical commercial identities independently
-- of current employee roles and mappings.

ALTER TABLE master_leads.verified_commercial_history
  ADD COLUMN previous_name varchar(160),
  ADD COLUMN next_name varchar(160),
  ADD COLUMN actor_name varchar(160),
  ADD COLUMN previous_kind text
    CHECK (previous_kind IN ('VENDEDOR','SUPERVISAO')),
  ADD COLUMN next_kind text
    CHECK (next_kind IN ('VENDEDOR','SUPERVISAO'));

GRANT SELECT (
  previous_name,
  next_name,
  actor_name,
  previous_kind,
  next_kind
)
ON master_leads.verified_commercial_history
TO master_app;

CREATE OR REPLACE VIEW master_leads.commercial_history_workspace
WITH (security_invoker = true)
AS
SELECT
  id,
  lead_id,
  display_name,
  segment,
  services,
  event_date,
  source,
  event_type,
  occurred_at,
  observed_at,
  coalesce(occurred_at, observed_at) AS event_at,
  source = 'EVENTO_ORIGEM'
    AND occurred_at IS NOT NULL AS confirmed,
  previous_responsible_id,
  next_responsible_id,
  actor_user_id,
  scope_verified_at,
  previous_responsible_id AS previous_id,
  next_responsible_id AS next_id,
  previous_name,
  next_name,
  actor_name,
  previous_kind,
  next_kind
FROM master_leads.verified_commercial_history;
