-- AI calls placed through the voice-agent vendor (pilot, 2026-12-07). One row per call: written
-- before the vendor is asked to dial, completed by its webhook (/api/ai-agent/webhook).
-- Server-only: every read and write goes through src/lib/ai-agent/sarvam.server.ts.
-- See docs/AI_AGENT_INSTRUCTIONS.md and src/lib/ai-agent/sarvam-rules.ts.

-- check:sql server-only: ai_calls
CREATE TABLE IF NOT EXISTS public.ai_calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  debtor_id uuid REFERENCES public.debtors(id) ON DELETE SET NULL,
  phone text NOT NULL,
  language text NOT NULL DEFAULT 'hi' CHECK (language IN ('hi', 'en', 'mr')),
  variables jsonb NOT NULL DEFAULT '{}'::jsonb,
  started_by text,
  status text NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested', 'placed', 'connected', 'no_answer', 'busy', 'failed', 'error')),
  vendor_attempt_id text,
  vendor_interaction_id text,
  failure_reason text,
  duration_seconds integer,
  billed_minutes integer,
  outcome text,
  ai_outcome text,
  promise_amount numeric,
  promise_date date,
  callback_at text,
  needs_human boolean NOT NULL DEFAULT false,
  summary text,
  final_variables jsonb,
  transcript jsonb,
  -- The call bridge (infra/ai-bridge): which bridge call this is and our own dial's ledger row.
  bridge_id text,
  bridge_started_at timestamptz,
  bridge_ended_at timestamptz,
  ledger_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz
);
CREATE INDEX IF NOT EXISTS ai_calls_client_created ON public.ai_calls (client_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS ai_calls_vendor_attempt
  ON public.ai_calls (vendor_attempt_id) WHERE vendor_attempt_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ai_calls_bridge
  ON public.ai_calls (bridge_id) WHERE bridge_id IS NOT NULL;
ALTER TABLE public.ai_calls ENABLE ROW LEVEL SECURITY;
GRANT ALL ON public.ai_calls TO service_role;

-- Erasing a company clears its AI calls too.
DO $patch$
DECLARE d text := pg_get_functiondef('public.erase_company_data(uuid)'::regprocedure);
BEGIN
  IF d NOT LIKE '%ai_calls%' THEN
    EXECUTE replace(
      d,
      'DELETE FROM telephony_calls WHERE client_id = p_client;',
      'DELETE FROM ai_calls WHERE client_id = p_client;
    DELETE FROM telephony_calls WHERE client_id = p_client;'
    );
  END IF;
END;
$patch$;
