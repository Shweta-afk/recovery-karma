-- Manager Scorecard leaves out AI test portfolios: their borrowers and loans are made up
-- (ai_call_portfolios.is_test). Patches the live definition from 20261202_manager_scorecard.sql.
DO $patch$
DECLARE
  d text := pg_get_functiondef('public.manager_scorecard(uuid, date, date)'::regprocedure);
  anchor text := 'AND COALESCE(t.manager_id, p.manager_id) IS NOT NULL';
BEGIN
  IF d LIKE '%ai_call_portfolios%' THEN RETURN; END IF;
  IF position(anchor IN d) = 0 THEN RAISE EXCEPTION 'manager_scorecard has changed: patch it by hand'; END IF;
  EXECUTE replace(d, anchor, anchor || '
      AND NOT EXISTS (SELECT 1 FROM ai_call_portfolios ap WHERE ap.portfolio_id = p.id AND ap.is_test)');
END;
$patch$;
