-- Teams are fixed once created (user, 2026-12-03): a company can create teams and change who is on
-- them, but the name, the manager and deleting a team go through SamvadX.
-- A trigger rather than dropping the update/delete policies: older migrations re-create those
-- policies when replayed, and this gives the person a readable message.
-- SECURITY INVOKER on purpose: current_user is then the caller's own role. Server actions (service
-- role: superadmin changes, a leaving manager's hand-over) and company erasure are not affected.
-- Saving a team unchanged is allowed, so a browser tab still on the old code can edit its agents.
CREATE OR REPLACE FUNCTION public.refuse_team_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Teams are fixed once created. Contact SamvadX to remove one.'
      USING ERRCODE = '42501';
  END IF;
  IF NEW.name IS DISTINCT FROM OLD.name
     OR NEW.manager_id IS DISTINCT FROM OLD.manager_id
     OR NEW.client_id IS DISTINCT FROM OLD.client_id
     OR NEW.predictive_queue IS DISTINCT FROM OLD.predictive_queue THEN
    RAISE EXCEPTION 'Teams are fixed once created. Contact SamvadX to change one.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.refuse_team_change() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS teams_fixed_once_created ON public.teams;
CREATE TRIGGER teams_fixed_once_created
  BEFORE UPDATE OR DELETE ON public.teams
  FOR EACH ROW EXECUTE FUNCTION public.refuse_team_change();
