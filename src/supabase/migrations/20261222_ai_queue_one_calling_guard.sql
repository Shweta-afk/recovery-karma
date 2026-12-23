-- Back to one AI call at a time (2026-12-22, ~15:34 IST). Dropping ai_call_queue_one_calling let
-- the queue start a call every 10 s: Railway listed four AI lines while the gateway had only 8612,
-- so three extra calls a round came back "busy" unrung. A trigger rather than the unique index,
-- because two rows were already "calling" when it went in. Drop it once every line is registered
-- on the gateway AND Railway's AI_BRIDGE_LINES lists exactly those lines.
CREATE OR REPLACE FUNCTION public.ai_queue_one_calling_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'calling' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'calling')
     AND EXISTS (SELECT 1 FROM public.ai_call_queue q WHERE q.status = 'calling' AND q.id <> NEW.id) THEN
    RAISE EXCEPTION 'one AI call at a time' USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS ai_queue_one_calling_guard ON public.ai_call_queue;
CREATE TRIGGER ai_queue_one_calling_guard BEFORE INSERT OR UPDATE OF status ON public.ai_call_queue
  FOR EACH ROW EXECUTE FUNCTION public.ai_queue_one_calling_guard();
