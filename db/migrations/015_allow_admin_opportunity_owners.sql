-- Permitir ADMINs ativos como responsáveis por oportunidades.
-- Preserva as restrições de área comercial dos VENDEDORES.
-- Não altera ou exclui registros existentes.

CREATE OR REPLACE FUNCTION public.enforce_opportunity_assignment()  
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  expected_area text;
BEGIN
  IF NOT NEW.is_opportunity THEN
    RETURN NEW;
  END IF;

  expected_area := CASE NEW.category
    WHEN 'Formatura' THEN 'FORMATURA'
    WHEN 'Batizado' THEN 'BATIZADO'
    WHEN 'Casamento' THEN 'CASAMENTO'
    WHEN 'Corporativo' THEN 'CORPORATIVO'
    WHEN 'Aniversário' THEN 'ANIVERSARIO'
  END;

  IF expected_area IS NULL THEN
    RAISE EXCEPTION
      'Oportunidade exige uma área comercial real.'
      USING ERRCODE = '23514',
            CONSTRAINT = 'opportunity_real_area';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = NEW.owner_id
      AND p.active = true
      AND p.status = 'ATIVO'
      AND (
        p.role = 'ADMIN'
        OR (
          p.role = 'VENDEDOR'
          AND EXISTS (
            SELECT 1
            FROM public.profile_commercial_areas pa
            WHERE pa.profile_id = p.id
              AND pa.area = expected_area
          )
        )
      )
  ) THEN
    RAISE EXCEPTION
      'Oportunidade exige responsável ativo e autorizado.'
      USING ERRCODE = '23514',
            CONSTRAINT = 'opportunity_seller_area';
  END IF;

  RETURN NEW;
END;
$$;
