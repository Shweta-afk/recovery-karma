-- AI Calls page for the pilot company (2026-12-17). ai_test_numbers = our own team's phones the AI
-- may ring, kept by the company's admin, beside SARVAM_PILOT_NUMBERS. Phones of real borrowers
-- are refused when adding (ai-test-actions.server.ts). ai_calls gets the listener's verdict.

-- check:sql server-only: ai_test_numbers
CREATE TABLE IF NOT EXISTS public.ai_test_numbers (
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  phone text NOT NULL CHECK (phone ~ '^[6-9][0-9]{9}$'),
  debtor_id uuid REFERENCES public.debtors(id) ON DELETE CASCADE,
  added_by uuid REFERENCES public.agents(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (client_id, phone)
);
ALTER TABLE public.ai_test_numbers ENABLE ROW LEVEL SECURITY;
GRANT ALL ON public.ai_test_numbers TO service_role;
REVOKE ALL ON public.ai_test_numbers FROM anon, authenticated;

-- A test portfolio's missed promises are not reported to managers and admins.
ALTER TABLE public.ai_call_portfolios ADD COLUMN IF NOT EXISTS is_test boolean NOT NULL DEFAULT true;

ALTER TABLE public.ai_calls
  ADD COLUMN IF NOT EXISTS review text CHECK (review IN ('good', 'fix')),
  ADD COLUMN IF NOT EXISTS review_note text,
  ADD COLUMN IF NOT EXISTS reviewed_by uuid REFERENCES public.agents(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;
