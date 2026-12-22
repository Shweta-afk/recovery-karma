-- One AI call at a time again (2026-12-22 ~16:30 IST): 8625-8627 turned out to be Abhiyanta Solutions'
-- people's extensions and queues 3108-3110 their teams' queues; SamvadX refused every dial on them.
-- Only 8612/3106 is the AI's. Drop again once more lines have their own free extension + queue.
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
