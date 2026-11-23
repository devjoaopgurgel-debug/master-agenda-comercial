-- 018: Preferências individuais, consentimento e idempotência dos avisos semanais.
-- Não envia mensagens e não altera agendas existentes.
CREATE TABLE public.whatsapp_weekly_agenda_preferences (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id),
  phone_e164 text NOT NULL CHECK(phone_e164 ~ '^[+][1-9][0-9]{7,14}),
  enabled boolean NOT NULL DEFAULT false,
  consent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT weekly_agenda_opt_in CHECK (NOT enabled OR consent_at IS NOT NULL)
);
ALTER TABLE public.whatsapp_weekly_agenda_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_weekly_agenda_preferences FORCE ROW LEVEL SECURITY;
CREATE POLICY whatsapp_weekly_preferences_own_select
 ON public.whatsapp_weekly_agenda_preferences FOR SELECT TO master_app
 USING (user_id = public.master_user());
CREATE POLICY whatsapp_weekly_preferences_own_insert
 ON public.whatsapp_weekly_agenda_preferences FOR INSERT TO master_app
 WITH CHECK (user_id = public.master_user());
CREATE POLICY whatsapp_weekly_preferences_own_update
 ON public.whatsapp_weekly_agenda_preferences FOR UPDATE TO master_app
 USING (user_id = public.master_user()) WITH CHECK (user_id = public.master_user());
GRANT SELECT ON public.whatsapp_weekly_agenda_preferences TO master_app;
GRANT INSERT(user_id,phone_e164,enabled,consent_at) ON public.whatsapp_weekly_agenda_preferences TO master_app;
GRANT UPDATE(phone_e164,enabled,consent_at) ON public.whatsapp_weekly_agenda_preferences TO master_app;

-- Tabela privada de envio: o papel de aplicação não recebe acesso direto.
CREATE TABLE public.whatsapp_weekly_agenda_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id),
  week_start date NOT NULL CHECK(extract(isodow from week_start)=1),
  status text NOT NULL CHECK(status IN ('PENDING','SENT','FAILED')),
  reserved_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  provider_message_id text,
  last_error text,
  UNIQUE(user_id,week_start)
);
ALTER TABLE public.whatsapp_weekly_agenda_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_weekly_agenda_deliveries FORCE ROW LEVEL SECURITY;

-- Usuário pode revogar consentimento a qualquer instante.
-- Uma nova ativação exige confirmação afirmativa na API.
CREATE FUNCTION public.touch_weekly_agenda_preference() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER touch_weekly_agenda_preference BEFORE UPDATE ON public.whatsapp_weekly_agenda_preferences
 FOR EACH ROW EXECUTE FUNCTION public.touch_weekly_agenda_preference();
REVOKE ALL ON FUNCTION public.touch_weekly_agenda_preference() FROM PUBLIC;
),
  enabled boolean NOT NULL DEFAULT false,
  consent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT weekly_agenda_opt_in CHECK (NOT enabled OR consent_at IS NOT NULL)
);
ALTER TABLE public.whatsapp_weekly_agenda_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_weekly_agenda_preferences FORCE ROW LEVEL SECURITY;
CREATE POLICY whatsapp_weekly_preferences_own_select
 ON public.whatsapp_weekly_agenda_preferences FOR SELECT TO master_app
 USING (user_id = public.master_user());
CREATE POLICY whatsapp_weekly_preferences_own_insert
 ON public.whatsapp_weekly_agenda_preferences FOR INSERT TO master_app
 WITH CHECK (user_id = public.master_user());
CREATE POLICY whatsapp_weekly_preferences_own_update
 ON public.whatsapp_weekly_agenda_preferences FOR UPDATE TO master_app
 USING (user_id = public.master_user()) WITH CHECK (user_id = public.master_user());
GRANT SELECT ON public.whatsapp_weekly_agenda_preferences TO master_app;
GRANT INSERT(user_id,phone_e164,enabled,consent_at) ON public.whatsapp_weekly_agenda_preferences TO master_app;
GRANT UPDATE(phone_e164,enabled,consent_at) ON public.whatsapp_weekly_agenda_preferences TO master_app;

-- Tabela privada de envio: o papel de aplicação não recebe acesso direto.
CREATE TABLE public.whatsapp_weekly_agenda_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id),
  week_start date NOT NULL CHECK(extract(isodow from week_start)=1),
  status text NOT NULL CHECK(status IN ('PENDING','SENT','FAILED')),
  reserved_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  provider_message_id text,
  last_error text,
  UNIQUE(user_id,week_start)
);
ALTER TABLE public.whatsapp_weekly_agenda_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_weekly_agenda_deliveries FORCE ROW LEVEL SECURITY;

-- Usuário pode revogar consentimento a qualquer instante.
-- Uma nova ativação exige confirmação afirmativa na API.
CREATE FUNCTION public.touch_weekly_agenda_preference() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER touch_weekly_agenda_preference BEFORE UPDATE ON public.whatsapp_weekly_agenda_preferences
 FOR EACH ROW EXECUTE FUNCTION public.touch_weekly_agenda_preference();
REVOKE ALL ON FUNCTION public.touch_weekly_agenda_preference() FROM PUBLIC;
