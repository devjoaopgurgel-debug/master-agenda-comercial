-- 008_security_and_cleanup.sql
--
-- Segurança e limpeza incremental após as migrations 001-007.
-- Esta migration:
-- 1. corrige search_path de funções antigas;
-- 2. interrompe a criação automática de integration_jobs;
-- 3. preserva a auditoria de compromissos;
-- 4. impede novos usos de "Geral" como categoria real;
-- 5. restringe anon/authenticated quando esses papéis existirem;
-- 6. habilita RLS nas tabelas internas ainda expostas;
-- 7. preserva o acesso necessário do master_app.
--
-- NÃO remove dados históricos.
-- NÃO exclui os integration_jobs antigos.
-- NÃO exclui a categoria Geral enquanto existir dado legado.

-- ============================================================
-- 1. SEARCH_PATH SEGURO EM FUNÇÕES ANTIGAS
-- ============================================================

CREATE OR REPLACE FUNCTION public.master_user()
RETURNS uuid
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT nullif(current_setting('app.user_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION public.prepare_sales_target_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD.amount IS DISTINCT FROM NEW.amount THEN
    NEW.version := OLD.version + 1;
    NEW.updated_at := now();
  END IF;

  RETURN NEW;
END;
$$;

-- ============================================================
-- 2. AUDITORIA DE COMPROMISSOS SEM GOOGLE / INTEGRATION_JOBS
-- ============================================================

CREATE OR REPLACE FUNCTION public.record_appointment_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  actor uuid;
  actor_label text;
  diffs jsonb := '{}';
  field text;
  before_row jsonb;
  action_label text;
BEGIN
  actor := master_user();

  SELECT name
  INTO actor_label
  FROM profiles
  WHERE id = actor;

  IF TG_OP = 'UPDATE' THEN
    before_row := to_jsonb(OLD);

    FOR field IN
      SELECT jsonb_object_keys(to_jsonb(NEW))
    LOOP
      IF field NOT IN ('updated_at', 'version', 'google_event_id')
         AND before_row -> field IS DISTINCT FROM to_jsonb(NEW) -> field
      THEN
        diffs :=
          diffs ||
          jsonb_build_object(
            field,
            jsonb_build_object(
              'before', before_row -> field,
              'after', to_jsonb(NEW) -> field
            )
          );
      END IF;
    END LOOP;

    IF diffs = '{}'::jsonb THEN
      RETURN NEW;
    END IF;
  END IF;

  action_label :=
    CASE
      WHEN TG_OP = 'INSERT'
        THEN 'Criou o compromisso'
      WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL
        THEN 'Excluiu o compromisso'
      WHEN OLD.owner_id IS DISTINCT FROM NEW.owner_id
        THEN 'Reatribuiu o compromisso'
      ELSE 'Atualizou o compromisso'
    END;

  INSERT INTO appointment_history(
    appointment_id,
    actor_id,
    actor_name,
    action,
    changes
  )
  VALUES(
    NEW.id,
    actor,
    coalesce(actor_label, 'Sistema'),
    action_label,
    diffs
  );

  RETURN NEW;
END;
$$;

-- ============================================================
-- 3. "GERAL" PASSA A SER SOMENTE FILTRO DE VISUALIZAÇÃO
-- ============================================================
--
-- Registros históricos que já possuem category='Geral' continuam
-- existindo e podem ser corrigidos posteriormente.
--
-- Novos registros não podem utilizar Geral.
-- Uma alteração futura também não pode transformar outra área em Geral.

CREATE OR REPLACE FUNCTION public.prevent_new_general_category()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.category = 'Geral' THEN
      RAISE EXCEPTION
        'Geral é somente um filtro de visualização e não pode ser salvo como área comercial.'
        USING ERRCODE = '23514',
              CONSTRAINT = 'general_filter_only';
    END IF;

    RETURN NEW;
  END IF;

  IF NEW.category IS DISTINCT FROM OLD.category
     AND NEW.category = 'Geral'
  THEN
    RAISE EXCEPTION
      'Geral é somente um filtro de visualização e não pode ser salvo como área comercial.'
      USING ERRCODE = '23514',
            CONSTRAINT = 'general_filter_only';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS prevent_new_general_category
ON public.appointments;

CREATE TRIGGER prevent_new_general_category
BEFORE INSERT OR UPDATE OF category
ON public.appointments
FOR EACH ROW
EXECUTE FUNCTION public.prevent_new_general_category();

-- ============================================================
-- 4. RLS NAS TABELAS INTERNAS QUE AINDA ESTAVAM SEM PROTEÇÃO
-- ============================================================

ALTER TABLE public.schema_migrations
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.sessions
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.auth_attempts
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.password_resets
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.appointment_categories
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.appointment_types
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.google_connections
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.oauth_states
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.integration_jobs
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.mail_outbox
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.admin_access_guard
ENABLE ROW LEVEL SECURITY;

-- O master_app precisa apenas consultar os catálogos utilizados
-- pela aplicação.

DROP POLICY IF EXISTS appointment_categories_master_read
ON public.appointment_categories;

CREATE POLICY appointment_categories_master_read
ON public.appointment_categories
FOR SELECT
TO master_app
USING (true);

DROP POLICY IF EXISTS appointment_types_master_read
ON public.appointment_types;

CREATE POLICY appointment_types_master_read
ON public.appointment_types
FOR SELECT
TO master_app
USING (true);

GRANT SELECT
ON public.appointment_categories, public.appointment_types
TO master_app;

-- ============================================================
-- 5. REMOVER EXECUÇÃO PÚBLICA DAS FUNÇÕES DA APLICAÇÃO
-- ============================================================

REVOKE EXECUTE ON FUNCTION public.master_user() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.master_admin() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.master_category() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.master_has_area(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.prepare_sales_target_update() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.record_sales_target_change() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.record_appointment_change() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.protect_last_admin() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.sync_legacy_commercial_area() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.enforce_opportunity_assignment() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.prevent_new_general_category() FROM PUBLIC;

-- Funções utilizadas diretamente pelas policies RLS.
GRANT EXECUTE
ON FUNCTION public.master_user()
TO master_app;

GRANT EXECUTE
ON FUNCTION public.master_admin()
TO master_app;

GRANT EXECUTE
ON FUNCTION public.master_category()
TO master_app;

GRANT EXECUTE
ON FUNCTION public.master_has_area(text)
TO master_app;

-- Funções de trigger não precisam ser executáveis diretamente
-- pelos usuários da aplicação.
REVOKE ALL
ON FUNCTION public.prepare_sales_target_update()
FROM PUBLIC;

REVOKE ALL
ON FUNCTION public.record_appointment_change()
FROM PUBLIC;

REVOKE ALL
ON FUNCTION public.prevent_new_general_category()
FROM PUBLIC;

REVOKE ALL
ON FUNCTION public.enforce_opportunity_assignment()
FROM PUBLIC;

REVOKE ALL
ON FUNCTION public.protect_last_admin()
FROM PUBLIC;

REVOKE ALL
ON FUNCTION public.record_sales_target_change()
FROM PUBLIC;

REVOKE ALL
ON FUNCTION public.sync_legacy_commercial_area()
FROM PUBLIC;

-- ============================================================
-- 6. ENDURECIMENTO DOS PAPÉIS SUPABASE
-- ============================================================
--
-- anon/authenticated existem no Supabase, mas normalmente não
-- existem no PGlite local. O bloco é condicional para que a mesma
-- migration funcione nos dois ambientes.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'anon'
  ) THEN
    EXECUTE
      'REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM anon';

    EXECUTE
      'REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM anon';

    EXECUTE
      'REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM anon';

    EXECUTE
      'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon';

    EXECUTE
      'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon';

    EXECUTE
      'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM anon';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'authenticated'
  ) THEN
    EXECUTE
      'REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM authenticated';

    EXECUTE
      'REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM authenticated';

    EXECUTE
      'REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM authenticated';

    EXECUTE
      'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM authenticated';

    EXECUTE
      'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM authenticated';

    EXECUTE
      'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM authenticated';
  END IF;
END;
$$;

-- O PostgreSQL concede EXECUTE de funções ao PUBLIC por padrão.
-- Impedimos que futuras funções da aplicação herdem isso.

ALTER DEFAULT PRIVILEGES
IN SCHEMA public
REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- ============================================================
-- 7. GARANTIAS FINAIS PARA O PAPEL DA APLICAÇÃO
-- ============================================================

GRANT USAGE
ON SCHEMA public
TO master_app;

GRANT EXECUTE
ON FUNCTION public.master_user()
TO master_app;

GRANT EXECUTE
ON FUNCTION public.master_admin()
TO master_app;

GRANT EXECUTE
ON FUNCTION public.master_category()
TO master_app;

GRANT EXECUTE
ON FUNCTION public.master_has_area(text)
TO master_app;