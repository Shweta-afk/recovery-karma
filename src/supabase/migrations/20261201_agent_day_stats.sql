-- Daily per-agent summary: calls, contacts, PTPs, collected and every time figure, one row per
-- agent per IST day (user, 2026-12-01). Written only by the server (service role) from that day's
-- call_logs + agent_status_log; screens read finished days from here and calculate only today.
-- See src/lib/agent-day-stats.ts.

CREATE TABLE IF NOT EXISTS public.agent_day_stats (
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  agent_id uuid NOT NULL REFERENCES public.agents(id) ON DELETE CASCADE,
  day date NOT NULL,
  calls integer NOT NULL DEFAULT 0,
  contacts integer NOT NULL DEFAULT 0,
  ptps integer NOT NULL DEFAULT 0,
  ptp_amount numeric NOT NULL DEFAULT 0,
  paid integer NOT NULL DEFAULT 0,
  paid_amount numeric NOT NULL DEFAULT 0,
  talk_seconds integer NOT NULL DEFAULT 0,
  ring_seconds integer,
  wrap_seconds integer,
  break_seconds integer,
  idle_seconds integer,
  signed_in_seconds integer,
  lunch_seconds integer,
  login_at timestamptz,
  logout_at timestamptz,
  presence_recorded boolean NOT NULL DEFAULT false,
  computed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_id, day)
);
CREATE INDEX IF NOT EXISTS agent_day_stats_client_day ON public.agent_day_stats (client_id, day);

-- Which company-days have been built. A built day with no row for an agent = that agent did
-- nothing that day; an unbuilt day is calculated live.
CREATE TABLE IF NOT EXISTS public.agent_day_stats_runs (
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  day date NOT NULL,
  computed_at timestamptz NOT NULL DEFAULT now(),
  shift_start text,
  shift_end text,
  break_start text,
  break_end text,
  PRIMARY KEY (client_id, day)
);

ALTER TABLE public.agent_day_stats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_day_stats_runs ENABLE ROW LEVEL SECURITY;

-- Read: an admin sees their company; anyone else sees the agents they can already see
-- (themselves, their team if they manage one). Same helpers as every other policy.
DROP POLICY IF EXISTS agent_day_stats_select ON public.agent_day_stats;
CREATE POLICY agent_day_stats_select ON public.agent_day_stats
  FOR SELECT TO authenticated
  USING (
    client_id = (SELECT auth_client_id())
    AND ((SELECT auth_role()) = 'admin' OR agent_id IN (SELECT auth_visible_agent_ids()))
  );

DROP POLICY IF EXISTS agent_day_stats_runs_select ON public.agent_day_stats_runs;
CREATE POLICY agent_day_stats_runs_select ON public.agent_day_stats_runs
  FOR SELECT TO authenticated
  USING (client_id = (SELECT auth_client_id()));

GRANT SELECT ON public.agent_day_stats TO authenticated;
GRANT SELECT ON public.agent_day_stats_runs TO authenticated;
GRANT ALL ON public.agent_day_stats TO service_role;
GRANT ALL ON public.agent_day_stats_runs TO service_role;
