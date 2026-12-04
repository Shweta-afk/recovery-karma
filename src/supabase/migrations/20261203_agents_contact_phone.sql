-- A person's own phone number, as contact information only (user, 2026-12-03). Deliberately NOT
-- agent_phone: that one is what the dialler matches agents by.
ALTER TABLE public.agents ADD COLUMN IF NOT EXISTS contact_phone text;

-- Erasing a company clears it too. 20261201_company_controls.sql carries the same line, so a
-- replay of that file doesn't undo this.
DO $patch$
DECLARE d text := pg_get_functiondef('public.erase_company_data(uuid)'::regprocedure);
BEGIN
  IF d NOT LIKE '%contact_phone%' THEN
    EXECUTE replace(d, 'agent_phone = NULL,', 'agent_phone = NULL, contact_phone = NULL,');
  END IF;
END;
$patch$;
