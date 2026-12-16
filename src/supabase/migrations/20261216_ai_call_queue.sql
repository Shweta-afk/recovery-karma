-- AI calls from Call Queue (pilot, 2026-12-16). ai_call_portfolios = the portfolios whose accounts
-- may be given to the AI (the button shows only there). ai_call_queue = accounts handed to the AI,
-- worked one at a time by src/lib/ai-agent/queue.server.ts.
-- Both are server-only. erase_company_data needs no change: deleting a company's portfolios and
-- borrowers deletes these rows with them.

-- check:sql server-only: ai_call_portfolios
CREATE TABLE IF NOT EXISTS public.ai_call_portfolios (
  portfolio_id uuid PRIMARY KEY REFERENCES public.portfolios(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  -- The bank the AI names to the borrower. portfolios.lender_name can hold a manager's name.
  bank_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ai_call_portfolios ENABLE ROW LEVEL SECURITY;
GRANT ALL ON public.ai_call_portfolios TO service_role;

-- check:sql server-only: ai_call_queue
CREATE TABLE IF NOT EXISTS public.ai_call_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  portfolio_id uuid NOT NULL REFERENCES public.portfolios(id) ON DELETE CASCADE,
  debtor_id uuid NOT NULL REFERENCES public.debtors(id) ON DELETE CASCADE,
  requested_by uuid REFERENCES public.agents(id) ON DELETE SET NULL,
  position integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'waiting'
    CHECK (status IN ('waiting', 'calling', 'done', 'failed', 'stopped')),
  reason text,
  ai_call_id uuid REFERENCES public.ai_calls(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz
);
-- An account can't be waiting for the AI twice.
CREATE UNIQUE INDEX IF NOT EXISTS ai_call_queue_one_open
  ON public.ai_call_queue (debtor_id) WHERE status IN ('waiting', 'calling');
-- The AI has one line, so one call at a time across the platform.
CREATE UNIQUE INDEX IF NOT EXISTS ai_call_queue_one_calling
  ON public.ai_call_queue ((true)) WHERE status = 'calling';
CREATE INDEX IF NOT EXISTS ai_call_queue_portfolio
  ON public.ai_call_queue (portfolio_id, created_at DESC);
ALTER TABLE public.ai_call_queue ENABLE ROW LEVEL SECURITY;
GRANT ALL ON public.ai_call_queue TO service_role;
REVOKE ALL ON public.ai_call_portfolios, public.ai_call_queue FROM anon, authenticated;
