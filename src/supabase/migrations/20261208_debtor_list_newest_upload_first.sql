-- Default list order: within each portfolio, the NEWEST upload first (user, 2026-12-08).
--
-- Accounts added to an existing portfolio (a second file merged in) used to go after every
-- older account, so on a 100-per-page list they started around page 11 and the manager and
-- agent took them for missing (Nita, DEC TVS BK, 637 accounts added 7 Dec). Portfolios keep
-- their order (oldest upload first); inside one, rows of the latest upload come first. Rows of
-- one upload share created_at batches and were already ordered by id within them.
-- Edits the live function; skipped if already applied, refused if the anchor isn't there.
DO $do$
DECLARE
  d text := pg_get_functiondef('public.debtor_list(jsonb)'::regprocedure);
  anchor constant text := $a$ELSE 'pf.uploaded_at, d.portfolio_id, d.created_at'$a$;
  new_order constant text := $a$ELSE 'pf.uploaded_at, d.portfolio_id, d.created_at DESC'$a$;
BEGIN
  IF position(new_order IN d) > 0 THEN
    RETURN;
  END IF;
  IF position(anchor IN d) = 0 THEN
    RAISE EXCEPTION 'debtor_list: default order anchor not found; not changed';
  END IF;
  EXECUTE replace(d, anchor, new_order);
END
$do$;
