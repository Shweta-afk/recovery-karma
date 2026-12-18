-- After an AI call (2026-12-18): giving the borrower to a person, the AI's settlement proposals, and
-- AI calls kept out of people's figures.

-- An account the AI spoke to that now needs a person. Rules: src/lib/ai-agent/handoff-rules.ts.
-- check:sql server-only: ai_handoffs
CREATE TABLE IF NOT EXISTS public.ai_handoffs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  portfolio_id uuid NOT NULL REFERENCES public.portfolios(id) ON DELETE CASCADE,
  debtor_id uuid NOT NULL REFERENCES public.debtors(id) ON DELETE CASCADE,
  ai_call_id uuid REFERENCES public.ai_calls(id) ON DELETE SET NULL,
  reason text NOT NULL CHECK (reason IN ('settlement', 'callback', 'dispute', 'paid')),
  suggested_agent_id uuid REFERENCES public.agents(id) ON DELETE SET NULL,
  suggested_why text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'assigned', 'dismissed')),
  assigned_agent_id uuid REFERENCES public.agents(id) ON DELETE SET NULL,
  -- NULL on an assigned row = given automatically.
  decided_by uuid REFERENCES public.agents(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS ai_handoffs_one_open
  ON public.ai_handoffs (debtor_id) WHERE status = 'open';
CREATE UNIQUE INDEX IF NOT EXISTS ai_handoffs_one_per_call
  ON public.ai_handoffs (ai_call_id) WHERE ai_call_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ai_handoffs_portfolio
  ON public.ai_handoffs (portfolio_id, created_at DESC);
ALTER TABLE public.ai_handoffs ENABLE ROW LEVEL SECURITY;
GRANT ALL ON public.ai_handoffs TO service_role;
REVOKE ALL ON public.ai_handoffs FROM anon, authenticated;

-- On = the suggested agent gets the account without anyone pressing a button.
ALTER TABLE public.ai_call_portfolios
  ADD COLUMN IF NOT EXISTS auto_assign boolean NOT NULL DEFAULT false;

-- A settlement the borrower accepted on an AI call. No requested_by: it is nobody's own proposal.
ALTER TABLE public.settlement_requests
  ADD COLUMN IF NOT EXISTS ai_call_id uuid REFERENCES public.ai_calls(id) ON DELETE SET NULL;

-- A manager also sees and decides the AI's proposals on accounts they can already see.
DROP POLICY IF EXISTS settlements_select ON public.settlement_requests;
CREATE POLICY settlements_select ON public.settlement_requests FOR SELECT TO authenticated USING (
  debtor_id IN (SELECT auth_client_debtor_ids())
  AND (
    (SELECT auth_role()) = 'admin'
    OR requested_by = (SELECT auth_agent_id())
    OR ((SELECT auth_role()) = 'manager' AND (
      requested_by IN (SELECT auth_visible_agent_ids())
      OR (ai_call_id IS NOT NULL AND debtor_id IN (SELECT auth_visible_debtor_ids()))))
  )
);
DROP POLICY IF EXISTS settlements_update ON public.settlement_requests;
CREATE POLICY settlements_update ON public.settlement_requests FOR UPDATE TO authenticated USING (
  debtor_id IN (SELECT auth_client_debtor_ids())
  AND (
    (SELECT auth_role()) = 'admin'
    OR ((SELECT auth_role()) = 'manager' AND (
      requested_by IN (SELECT auth_visible_agent_ids())
      OR (ai_call_id IS NOT NULL AND debtor_id IN (SELECT auth_visible_debtor_ids()))))
  )
) WITH CHECK (debtor_id IN (SELECT auth_client_debtor_ids()));

-- AI calls (call_type 'bot') count in the AI Report only: not in a manager's calls, contacts or
-- promises, nor as an agent's projected collection.
DO $patch$
DECLARE d text; a text;
BEGIN
  d := pg_get_functiondef('public.manager_scorecard(uuid, date, date)'::regprocedure);
  IF d NOT LIKE '%''bot''%' THEN
    a := 'AND c.dial_mode IS DISTINCT FROM ''no_call''';
    IF position(a IN d) = 0 OR position('WHERE (c.outcome = ''promised'' AND c.promise_date BETWEEN' IN d) = 0 THEN
      RAISE EXCEPTION 'manager_scorecard has changed: patch it by hand';
    END IF;
    d := replace(d, a, a || ' AND c.call_type IS DISTINCT FROM ''bot''');
    d := replace(d, 'WHERE (c.outcome = ''promised'' AND c.promise_date BETWEEN',
      'WHERE c.call_type IS DISTINCT FROM ''bot'' AND ((c.outcome = ''promised'' AND c.promise_date BETWEEN');
    a := '(c.outcome = ''partial_paid'' AND c.balance_date BETWEEN p_from AND LEAST(p_to, b.today - 1))';
    IF position(a IN d) = 0 THEN RAISE EXCEPTION 'manager_scorecard has changed: patch it by hand'; END IF;
    EXECUTE replace(d, a, a || ')');
  END IF;

  d := pg_get_functiondef('public.collection_mis(uuid, uuid[], date, date)'::regprocedure);
  IF d NOT LIKE '%''bot''%' THEN
    IF position('cl.promise_date, cl.balance_amount, cl.balance_date' IN d) = 0
       OR position('WHERE (l.outcome = ''promised''' IN d) = 0 THEN
      RAISE EXCEPTION 'collection_mis has changed: patch it by hand';
    END IF;
    d := replace(d, 'cl.promise_date, cl.balance_amount, cl.balance_date',
      'cl.promise_date, cl.balance_amount, cl.balance_date, cl.call_type');
    d := replace(d, 'JOIN open_debtors od ON od.id = l.debtor_id
    WHERE (l.outcome = ''promised''', 'JOIN open_debtors od ON od.id = l.debtor_id AND l.call_type IS DISTINCT FROM ''bot''
    WHERE (l.outcome = ''promised''');
    IF d NOT LIKE '%''bot''%' THEN RAISE EXCEPTION 'collection_mis has changed: patch it by hand'; END IF;
    EXECUTE d;
  END IF;
END;
$patch$;
