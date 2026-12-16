-- Narrow read projections for the technical console. Keep 018/019 table ACLs intact.
CREATE FUNCTION master_internal.technical_integration_status()
RETURNS TABLE (connection_status text, enabled boolean, source_approved boolean, last_operation_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT c.connection_status, c.enabled, c.source_approved_at IS NOT NULL,
    (SELECT l.recorded_at FROM master_internal.integration_audit_log l
     WHERE l.connection_id = c.id ORDER BY l.recorded_at DESC, l.id LIMIT 1)
  FROM master_internal.integration_connections c
  WHERE master_internal.current_special_access() = 'TECHNICAL_OWNER'
    AND c.provider = 'BOTCONVERSA' AND c.company_id = '210917'
$$;

CREATE FUNCTION master_internal.technical_user_mappings(page_offset integer)
RETURNS TABLE (
  id uuid, profile_id uuid, display_name text, external_id text, company_id text,
  classification text, active boolean, updated_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.id, p.id, p.name, m.external_responsible_id, c.company_id,
    CASE WHEN p.active AND p.status = 'ATIVO' AND a.access_kind = 'LEAD_SUPERVISOR' THEN 'SUPERVISAO'
         WHEN p.active AND p.status = 'ATIVO' AND p.role = 'VENDEDOR' THEN 'VENDEDOR'
         ELSE 'FORA_OPERACAO' END,
    m.ended_at IS NULL, coalesce(m.ended_at, m.linked_at)
  FROM master_internal.integration_user_mappings m
  JOIN master_internal.integration_connections c ON c.id = m.connection_id
  JOIN public.profiles p ON p.id = m.profile_id
  LEFT JOIN master_internal.special_access a ON a.profile_id = p.id AND a.revoked_at IS NULL
  WHERE master_internal.current_special_access() = 'TECHNICAL_OWNER'
    AND c.provider = 'BOTCONVERSA' AND c.company_id = '210917'
    AND page_offset BETWEEN 0 AND 149985
  ORDER BY coalesce(m.ended_at, m.linked_at) DESC, m.id
  LIMIT 16 OFFSET greatest(0, least(page_offset, 149985))
$$;

CREATE FUNCTION master_internal.technical_access_directory()
RETURNS TABLE (display_name text, access_kind text, granted_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.name, a.access_kind, a.granted_at
  FROM master_internal.special_access a
  JOIN public.profiles p ON p.id = a.profile_id
  WHERE master_internal.current_special_access() = 'TECHNICAL_OWNER'
    AND a.revoked_at IS NULL AND p.active AND p.status = 'ATIVO' AND p.role = 'ADMIN'
  ORDER BY a.access_kind, p.name, p.id
$$;

CREATE FUNCTION master_internal.technical_audit_events(event_action text, page_offset integer)
RETURNS TABLE (id uuid, action text, actor_name text, recorded_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT l.id, l.action, p.name, l.recorded_at
  FROM master_internal.integration_audit_log l
  JOIN master_internal.integration_connections c ON c.id = l.connection_id
  JOIN public.profiles p ON p.id = l.actor_id
  WHERE master_internal.current_special_access() = 'TECHNICAL_OWNER'
    AND c.provider = 'BOTCONVERSA' AND c.company_id = '210917'
    AND (event_action IS NULL OR l.action = event_action)
    AND page_offset BETWEEN 0 AND 149985
  ORDER BY l.recorded_at DESC, l.id
  LIMIT 16 OFFSET greatest(0, least(page_offset, 149985))
$$;

REVOKE ALL ON FUNCTION
  master_internal.technical_integration_status(),
  master_internal.technical_user_mappings(integer),
  master_internal.technical_access_directory(),
  master_internal.technical_audit_events(text, integer)
FROM PUBLIC, master_identity_runtime;

DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = role_name) THEN
      EXECUTE format(
        'REVOKE ALL ON FUNCTION master_internal.technical_integration_status(), master_internal.technical_user_mappings(integer), master_internal.technical_access_directory(), master_internal.technical_audit_events(text, integer) FROM %I',
        role_name
      );
    END IF;
  END LOOP;
END
$$;

GRANT EXECUTE ON FUNCTION
  master_internal.technical_integration_status(),
  master_internal.technical_user_mappings(integer),
  master_internal.technical_access_directory(),
  master_internal.technical_audit_events(text, integer)
TO master_app;
