-- Manager -> Call Queue -> AI Queue is the ordinary Call Queue screen (user, 2026-12-18). Its Disposition
-- filter goes by "the latest call by this queue's agents", and the AI's calls carry no agent, so they
-- were never counted. With p.with_ai (sent by the AI Queue only) they are; every other screen gets
-- exactly what it got before. Edits one fragment of the live function; skipped if already applied.
DO $do$
DECLARE
  d text := pg_get_functiondef('public.debtor_list(jsonb)'::regprocedure);
  anchor constant text := $a$c.agent_id = ANY ($2) ORDER BY c.created_at DESC LIMIT 1) oc ON true$a$;
  with_ai constant text := $a$(c.agent_id = ANY ($2) OR ($1->>''with_ai'' = ''true'' AND c.agent_id IS NULL)) ORDER BY c.created_at DESC LIMIT 1) oc ON true$a$;
BEGIN
  IF position('with_ai' IN d) > 0 THEN
    RETURN;
  END IF;
  IF position(anchor IN d) = 0 THEN
    RAISE EXCEPTION 'debtor_list: the own-outcome fragment was not found; not changed';
  END IF;
  EXECUTE replace(d, anchor, with_ai);
END
$do$;
