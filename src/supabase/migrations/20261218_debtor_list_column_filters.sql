-- Call Queue: a filter on every column (user, 2026-12-18). Adds three filters to debtor_list:
--   p.phone          digits the borrower's main number contains
--   p.scheduled      'today' | 'overdue' | 'upcoming' | 'none' — the open PTP date (Scheduled column)
--   p.extra_filters  {"<bank-file column>": "<text>"} — each column's value contains that text
-- Every screen that sends none of these gets exactly what it got before. Edits two fragments of
-- the live function; skipped if already applied.
DO $do$
DECLARE
  d text := pg_get_functiondef('public.debtor_list(jsonb)'::regprocedure);
  lc_anchor constant text := $a$IF queue AND (statuses IS NOT NULL OR p->>'sort' IN$a$;
  lc_new constant text := $a$IF queue AND (statuses IS NOT NULL OR p->>'scheduled' IS NOT NULL OR p->>'sort' IN$a$;
  filter_anchor constant text := $a$  IF queue THEN
    IF statuses IS NOT NULL THEN$a$;
  filter_new constant text := $a$  IF coalesce(p->>'phone', '') <> '' THEN
    filter_sql := filter_sql || ' AND strpos(regexp_replace(coalesce(d.phone_primary, ''''), ''[^0-9]'', '''', ''g''), $1->>''phone'') > 0';
  END IF;
  IF jsonb_typeof(p->'extra_filters') = 'object' THEN
    filter_sql := filter_sql || ' AND NOT EXISTS (SELECT 1 FROM jsonb_each_text($1->''extra_filters'') xf'
      || ' WHERE btrim(xf.value) <> '''' AND strpos(lower(coalesce(d.extra->>xf.key, '''')), lower(btrim(xf.value))) = 0)';
  END IF;
  IF queue THEN
    IF p->>'scheduled' = 'today' THEN
      filter_sql := filter_sql || ' AND lc.outcome = ''promised'' AND lc.promise_date = $6';
    ELSIF p->>'scheduled' = 'overdue' THEN
      filter_sql := filter_sql || ' AND lc.outcome = ''promised'' AND lc.promise_date < $6';
    ELSIF p->>'scheduled' = 'upcoming' THEN
      filter_sql := filter_sql || ' AND lc.outcome = ''promised'' AND lc.promise_date > $6';
    ELSIF p->>'scheduled' = 'none' THEN
      filter_sql := filter_sql || ' AND (lc.outcome IS DISTINCT FROM ''promised'' OR lc.promise_date IS NULL)';
    END IF;
    IF statuses IS NOT NULL THEN$a$;
BEGIN
  IF position('extra_filters' IN d) > 0 THEN
    RETURN;
  END IF;
  IF position(lc_anchor IN d) = 0 OR position(filter_anchor IN d) = 0 THEN
    RAISE EXCEPTION 'debtor_list: an expected fragment was not found; not changed';
  END IF;
  EXECUTE replace(replace(d, lc_anchor, lc_new), filter_anchor, filter_new);
END
$do$;
