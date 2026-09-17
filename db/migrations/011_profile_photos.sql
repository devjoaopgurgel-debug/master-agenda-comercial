-- Foto de perfil opcional armazenada separadamente dos dados de identidade.
-- A aplicação limita o arquivo a 2 MiB e valida assinatura e dimensões antes
-- de gravar. Esta migration não altera nem migra perfis existentes.

CREATE TABLE public.profile_photos (
  profile_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  content bytea NOT NULL,
  content_type text NOT NULL CHECK (
    content_type IN ('image/jpeg','image/png','image/webp')
  ),
  file_size integer NOT NULL CHECK (file_size BETWEEN 1 AND 2097152),
  width integer NOT NULL CHECK (width BETWEEN 1 AND 4096),
  height integer NOT NULL CHECK (height BETWEEN 1 AND 4096),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.profile_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profile_photos FORCE ROW LEVEL SECURITY;

CREATE POLICY profile_photo_read
  ON public.profile_photos FOR SELECT TO master_app
  USING(public.master_admin() OR profile_id = public.master_user());

CREATE POLICY profile_photo_insert
  ON public.profile_photos FOR INSERT TO master_app
  WITH CHECK(profile_id = public.master_user());

CREATE POLICY profile_photo_update
  ON public.profile_photos FOR UPDATE TO master_app
  USING(profile_id = public.master_user())
  WITH CHECK(profile_id = public.master_user());

CREATE POLICY profile_photo_delete
  ON public.profile_photos FOR DELETE TO master_app
  USING(profile_id = public.master_user());

GRANT SELECT, INSERT, UPDATE, DELETE
ON public.profile_photos TO master_app;

REVOKE ALL ON public.profile_photos FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON public.profile_photos FROM anon';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON public.profile_photos FROM authenticated';
  END IF;
END;
$$;
