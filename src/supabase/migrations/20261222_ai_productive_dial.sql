-- AI Productive Dial (user, 2026-12-22): like an agent, the AI's one extension (8612) stays in its
-- own queue (3106) while SamvadX has the calling service ring several borrowers; the AI call starts
-- only once a borrower picks up. ai_calls.status 'dialling' = the borrower's phone is ringing and no
-- AI call exists yet. Per portfolio, off until switched on (ai_call_portfolios.productive).
ALTER TABLE public.ai_calls DROP CONSTRAINT IF EXISTS ai_calls_status_check;
ALTER TABLE public.ai_calls ADD CONSTRAINT ai_calls_status_check CHECK (status = ANY (ARRAY[
  'dialling', 'requested', 'placed', 'connected', 'no_answer', 'busy', 'failed', 'error']));
ALTER TABLE public.ai_calls ADD COLUMN IF NOT EXISTS dial_mode text;
ALTER TABLE public.ai_call_portfolios ADD COLUMN IF NOT EXISTS productive boolean NOT NULL DEFAULT false;
