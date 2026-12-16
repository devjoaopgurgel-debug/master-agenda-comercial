CREATE TABLE master_internal.special_access (
  profile_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE RESTRICT,
  access_kind text NOT NULL CHECK (access_kind IN ('TECHNICAL_OWNER', 'LEAD_SUPERVISOR')),
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz CHECK (revoked_at >= granted_at)
);

ALTER TABLE master_internal.special_access ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON master_internal.special_access FROM PUBLIC, master_app;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'master_identity_runtime') THEN
    CREATE ROLE master_identity_runtime NOLOGIN;
  END IF;
END;
$$;

CREATE FUNCTION master_internal.is_technical_identity(target_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM master_internal.special_access
    WHERE profile_id = target_id AND access_kind = 'TECHNICAL_OWNER'
  )
$$;

CREATE FUNCTION master_internal.current_special_access()
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.access_kind
  FROM master_internal.special_access a
  JOIN public.profiles p ON p.id = a.profile_id
  JOIN public.sessions s ON s.user_id = p.id
    AND s.token_hash = nullif(current_setting('app.session_token_hash', true), '')
    AND s.expires_at > statement_timestamp()
  WHERE p.id = public.master_user() AND p.role = 'ADMIN'
    AND p.active AND p.status = 'ATIVO' AND a.revoked_at IS NULL
$$;

CREATE FUNCTION master_internal.is_protected_identity(target_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM master_internal.special_access
    WHERE profile_id = target_id
      AND (access_kind = 'TECHNICAL_OWNER' OR revoked_at IS NULL)
  )
$$;

CREATE FUNCTION master_internal.validate_special_access()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- Serialize granting with changes to identities and pending recovery.
  LOCK TABLE public.profiles IN SHARE ROW EXCLUSIVE MODE;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.profile_id IS DISTINCT FROM OLD.profile_id
       OR NEW.access_kind IS DISTINCT FROM OLD.access_kind
       OR NEW.granted_at IS DISTINCT FROM OLD.granted_at THEN
      RAISE EXCEPTION 'A identidade da concessão é imutável.' USING ERRCODE = '23514';
    END IF;
    IF NEW.revoked_at IS NOT DISTINCT FROM OLD.revoked_at THEN
      RETURN NEW;
    END IF;
  END IF;
  IF NEW.revoked_at IS NULL AND NOT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = NEW.profile_id AND p.role = 'ADMIN'
      AND p.active AND p.status = 'ATIVO'
      AND NOT EXISTS (
        SELECT 1 FROM public.invitations i
        WHERE i.user_id = p.id AND i.state <> 'ACEITO'
      )
  ) THEN
    RAISE EXCEPTION 'A concessão requer uma conta administrativa ativa.' USING ERRCODE = '23514';
  END IF;
  DELETE FROM public.sessions WHERE user_id = NEW.profile_id;
  DELETE FROM public.password_resets WHERE user_id = NEW.profile_id;
  RETURN NEW;
END;
$$;

CREATE FUNCTION master_internal.protect_special_identity()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF master_internal.is_protected_identity(OLD.id) THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'Conta protegida.' USING ERRCODE = '42501';
    END IF;
    IF master_internal.is_technical_identity(OLD.id) THEN
      IF (to_jsonb(OLD) - 'last_login_at') IS DISTINCT FROM (to_jsonb(NEW) - 'last_login_at') THEN
        RAISE EXCEPTION 'Conta protegida.' USING ERRCODE = '42501';
      END IF;
    ELSIF ROW(OLD.id, OLD.email, OLD.role, OLD.active, OLD.status)
          IS DISTINCT FROM ROW(NEW.id, NEW.email, NEW.role, NEW.active, NEW.status) THEN
      RAISE EXCEPTION 'Conta protegida.' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION master_internal.is_technical_identity(uuid),
  master_internal.current_special_access(), master_internal.validate_special_access(),
  master_internal.is_protected_identity(uuid), master_internal.protect_special_identity() FROM PUBLIC, master_app;
DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('REVOKE ALL ON master_internal.special_access FROM %I', role_name);
      EXECUTE format(
        'REVOKE ALL ON FUNCTION master_internal.is_technical_identity(uuid), master_internal.current_special_access(), master_internal.validate_special_access(), master_internal.is_protected_identity(uuid), master_internal.protect_special_identity() FROM %I',
        role_name
      );
    END IF;
  END LOOP;
END;
$$;

GRANT EXECUTE ON FUNCTION master_internal.current_special_access() TO master_app;
GRANT USAGE ON SCHEMA master_internal TO master_identity_runtime;
GRANT EXECUTE ON FUNCTION master_internal.is_technical_identity(uuid),
  master_internal.is_protected_identity(uuid) TO master_identity_runtime;

CREATE TRIGGER validate_special_access
  BEFORE INSERT OR UPDATE ON master_internal.special_access
  FOR EACH ROW EXECUTE FUNCTION master_internal.validate_special_access();

CREATE TRIGGER protect_special_identity
  BEFORE UPDATE OR DELETE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION master_internal.protect_special_identity();
