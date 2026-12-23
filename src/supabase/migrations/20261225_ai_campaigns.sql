-- AI call campaigns (user, 2026-12-23): a manager schedules AI calls: which accounts, which days and
-- hours, how many tries. The accounts are fixed when it is made. While its hours are on,
-- src/lib/ai-agent/campaigns.server.ts hands them to ai_call_queue a few at a time, so every rule of
-- the AI's list (do-not-call, twice a day, promises not due, turns between teams) still applies.
-- Server-only. erase_company_data needs no change: deleting a company's portfolios and borrowers
-- deletes these rows with them.

-- check:sql server-only: ai_campaigns
CREATE TABLE IF NOT EXISTS public.ai_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  portfolio_id uuid NOT NULL REFERENCES public.portfolios(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  created_by uuid REFERENCES public.agents(id) ON DELETE SET NULL,
  -- IST days, both included.
  start_date date NOT NULL,
  end_date date NOT NULL,
  -- 0 = Sunday … 6 = Saturday.
  weekdays smallint[] NOT NULL
    CHECK (cardinality(weekdays) BETWEEN 1 AND 7 AND weekdays <@ ARRAY[0,1,2,3,4,5,6]::smallint[]),
  -- "HH:MM" IST.
  window_start text NOT NULL CHECK (window_start ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  window_end text NOT NULL CHECK (window_end ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  -- Calls to one borrower: in the whole campaign, and in one day.
  max_tries smallint NOT NULL DEFAULT 3 CHECK (max_tries BETWEEN 1 AND 10),
  tries_per_day smallint NOT NULL DEFAULT 1 CHECK (tries_per_day BETWEEN 1 AND 2),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'stopped', 'done')),
  -- Why it ended or was paused.
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  CHECK (window_start >= '08:00' AND window_end <= '20:00' AND window_start < window_end),
  CHECK (end_date >= start_date)
);
CREATE INDEX IF NOT EXISTS ai_campaigns_portfolio ON public.ai_campaigns (portfolio_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_campaigns_active ON public.ai_campaigns (status) WHERE status = 'active';

-- check:sql server-only: ai_campaign_accounts
CREATE TABLE IF NOT EXISTS public.ai_campaign_accounts (
  campaign_id uuid NOT NULL REFERENCES public.ai_campaigns(id) ON DELETE CASCADE,
  debtor_id uuid NOT NULL REFERENCES public.debtors(id) ON DELETE CASCADE,
  position integer NOT NULL DEFAULT 0,
  PRIMARY KEY (campaign_id, debtor_id)
);
CREATE INDEX IF NOT EXISTS ai_campaign_accounts_debtor ON public.ai_campaign_accounts (debtor_id);

ALTER TABLE public.ai_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_campaign_accounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_campaigns, public.ai_campaign_accounts FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ai_campaigns TO service_role;
GRANT ALL ON public.ai_campaign_accounts TO service_role;

-- Which campaign handed the account over; NULL = a manager's own list.
ALTER TABLE public.ai_call_queue
  ADD COLUMN IF NOT EXISTS campaign_id uuid REFERENCES public.ai_campaigns(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS ai_call_queue_campaign
  ON public.ai_call_queue (campaign_id, debtor_id) WHERE campaign_id IS NOT NULL;

-- Where each account of these campaigns stands. The one place this is decided.
--   settled: the AI had a conversation, or it is a wrong number: not called again. The list of
--   results that are NOT a conversation is NO_TALK in src/lib/ai-agent/live-rules.ts (a test compares them).
--   gone: paid, removed or archived since the campaign was made.
CREATE OR REPLACE FUNCTION public.ai_campaign_state(p_campaigns uuid[], p_day timestamptz)
RETURNS TABLE (campaign_id uuid, debtor_id uuid, pos integer, tries bigint, goes_today bigint,
               last_at timestamptz, talked boolean, settled boolean, promised numeric, gone boolean)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT a.campaign_id, a.debtor_id, a.position,
         COALESCE(q.tries, 0), COALESCE(q.goes_today, 0), q.last_at,
         COALESCE(q.talked, false), COALESCE(q.talked OR q.wrong, false), q.promised,
         (d.archived_at IS NOT NULL OR d.status::text IN ('paid', 'removed'))
  FROM ai_campaign_accounts a
  JOIN debtors d ON d.id = a.debtor_id
  LEFT JOIN (
    SELECT w.campaign_id, w.debtor_id,
           count(w.ai_call_id) AS tries,
           -- A turn that ended without a call ("already spoken to today") still used today's turn.
           count(*) FILTER (WHERE w.started_at >= p_day) AS goes_today,
           max(w.started_at) AS last_at,
           bool_or(c.status = 'connected' AND c.ai_outcome IS NOT NULL AND c.ai_outcome NOT IN
             ('not_borrower', 'wrong_number', 'ended_early', 'no_conversation', 'call_screening',
              'no_answer', 'voicemail')) AS talked,
           bool_or(COALESCE(c.ai_outcome = 'wrong_number', false)) AS wrong,
           max(c.promise_amount) FILTER (WHERE c.ai_outcome = 'ptp') AS promised
    FROM ai_call_queue w
    LEFT JOIN ai_calls c ON c.id = w.ai_call_id
    WHERE w.campaign_id = ANY (p_campaigns)
    GROUP BY w.campaign_id, w.debtor_id
  ) q ON q.campaign_id = a.campaign_id AND q.debtor_id = a.debtor_id
  WHERE a.campaign_id = ANY (p_campaigns);
$$;

-- The next accounts of one campaign: everybody's first call before anybody's second. p_before = the
-- last call must have started before this (the gap between two calls to one person).
CREATE OR REPLACE FUNCTION public.ai_campaign_next(
  p_campaign uuid, p_day timestamptz, p_before timestamptz, p_limit integer)
RETURNS TABLE (debtor_id uuid)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT s.debtor_id
  FROM ai_campaign_state(ARRAY[p_campaign], p_day) s
  JOIN ai_campaigns k ON k.id = s.campaign_id
  WHERE NOT s.settled AND NOT s.gone
    AND s.tries < k.max_tries AND s.goes_today < k.tries_per_day
    AND (s.last_at IS NULL OR s.last_at < p_before)
    AND NOT EXISTS (SELECT 1 FROM ai_call_queue o
                    WHERE o.debtor_id = s.debtor_id AND o.status IN ('waiting', 'calling'))
  ORDER BY s.tries, s.goes_today, s.pos
  LIMIT p_limit;
$$;

-- Each campaign in numbers. left_n = may still be called; 0 = nothing left to do.
CREATE OR REPLACE FUNCTION public.ai_campaign_progress(p_campaigns uuid[], p_day timestamptz)
RETURNS TABLE (campaign_id uuid, accounts bigint, called bigint, calls bigint, talked bigint,
               promised bigint, promised_amount numeric, gone bigint, left_n bigint)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT s.campaign_id, count(*), count(*) FILTER (WHERE s.tries > 0), COALESCE(sum(s.tries), 0)::bigint,
         count(*) FILTER (WHERE s.talked), count(s.promised), COALESCE(sum(s.promised), 0),
         count(*) FILTER (WHERE s.gone AND s.tries = 0),
         count(*) FILTER (WHERE NOT s.settled AND NOT s.gone AND s.tries < k.max_tries)
  FROM ai_campaign_state(p_campaigns, p_day) s
  JOIN ai_campaigns k ON k.id = s.campaign_id
  GROUP BY s.campaign_id;
$$;

REVOKE ALL ON FUNCTION public.ai_campaign_state(uuid[], timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ai_campaign_next(uuid, timestamptz, timestamptz, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ai_campaign_progress(uuid[], timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_campaign_state(uuid[], timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.ai_campaign_next(uuid, timestamptz, timestamptz, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.ai_campaign_progress(uuid[], timestamptz) TO service_role;
