-- AI calling for every company (user, 2026-12-23): a switch per company instead of a list in the
-- code. SamvadX (superadmin) sets enabled, max_calls and monthly_minutes; the company's admin sets
-- the rest and picks its portfolios. Off unless a row says on. Read by src/lib/ai-agent/settings.server.ts.
-- Apply BEFORE deploying the code: without this table AI calling is off for everyone.

-- check:sql server-only: client_ai_settings
CREATE TABLE IF NOT EXISTS public.client_ai_settings (
  client_id uuid PRIMARY KEY REFERENCES public.clients(id) ON DELETE CASCADE,
  -- SamvadX's side.
  enabled boolean NOT NULL DEFAULT false,
  -- AI agents assigned to this company = its AI calls ringing or talking at once. The server keeps
  -- the total over all companies within the AI agents that exist (agentsFree, settings.ts).
  max_calls integer NOT NULL DEFAULT 1 CHECK (max_calls BETWEEN 1 AND 20),
  -- AI minutes a calendar month (IST); NULL = no limit.
  monthly_minutes integer CHECK (monthly_minutes > 0),
  updated_by_superadmin uuid,
  -- The company admin's side.
  paused boolean NOT NULL DEFAULT false,
  window_start text NOT NULL DEFAULT '08:00' CHECK (window_start ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  window_end text NOT NULL DEFAULT '20:00' CHECK (window_end ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  -- Off = the AI never names a settlement amount, even when the bank file has one.
  offer_settlement boolean NOT NULL DEFAULT true,
  updated_by_agent uuid REFERENCES public.agents(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (window_start >= '08:00' AND window_end <= '20:00' AND window_start < window_end)
);
ALTER TABLE public.client_ai_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.client_ai_settings FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.client_ai_settings TO service_role;

-- Axiotta Technologies was on by the list in the code, with all seven AI extensions.
INSERT INTO public.client_ai_settings (client_id, enabled, max_calls)
SELECT id, true, 7 FROM public.clients WHERE id = '0a3aedc6-4227-455c-8c89-6821194e2442'
ON CONFLICT (client_id) DO NOTHING;

-- Off keeps the row, so the portfolio's past AI calls stay in the AI Report.
ALTER TABLE public.ai_call_portfolios ADD COLUMN IF NOT EXISTS enabled boolean NOT NULL DEFAULT true;

-- AI calls and minutes per company, today and this month.
CREATE OR REPLACE FUNCTION public.ai_company_usage(p_day timestamptz, p_month timestamptz)
RETURNS TABLE (client_id uuid, calls_today bigint, calls_month bigint, talked_month bigint, minutes_month numeric)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT a.client_id,
         count(*) FILTER (WHERE a.created_at >= p_day),
         count(*),
         count(*) FILTER (WHERE a.status = 'connected'),
         COALESCE(sum(a.billed_minutes), 0)::numeric
  FROM ai_calls a
  WHERE a.created_at >= p_month
  GROUP BY a.client_id;
$$;
REVOKE ALL ON FUNCTION public.ai_company_usage(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_company_usage(timestamptz, timestamptz) TO service_role;
