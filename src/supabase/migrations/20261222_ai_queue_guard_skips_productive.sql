-- AI Productive Dial rings several borrowers at once (paced in code, productive-rules.ts). The
-- one-at-a-time guard now covers only portfolios NOT switched to it.
CREATE OR REPLACE FUNCTION public.ai_queue_one_calling_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'calling' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'calling')
     AND NOT EXISTS (SELECT 1 FROM public.ai_call_portfolios p
                     WHERE p.portfolio_id = NEW.portfolio_id AND p.productive)
     AND EXISTS (SELECT 1 FROM public.ai_call_queue q
                 WHERE q.status = 'calling' AND q.id <> NEW.id
                   AND NOT EXISTS (SELECT 1 FROM public.ai_call_portfolios p2
                                   WHERE p2.portfolio_id = q.portfolio_id AND p2.productive)) THEN
    RAISE EXCEPTION 'one AI call at a time' USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END $$;
