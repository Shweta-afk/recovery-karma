-- Manager scorecard (Admin → Manager Scorecard, 2026-12-02): one row per manager of a company
-- for an IST day range. Called only by src/lib/manager-scorecard.server.ts with the service role
-- after verifyCaller, so the caller's company is passed in. Reads only; changes nothing.
--
-- A portfolio belongs to ONE manager: its team's manager, else portfolios.manager_id (so a
-- portfolio is never counted for two managers).
--   accounts   = accounts in the manager's LIVE portfolios (not closed, not past end date), now.
--   worked     = of those, accounts with at least one call in the range (anyone's, not 'no_call').
--   calls / contacts = calls in the range on any of the manager's portfolios' accounts;
--                contact = any outcome except no_answer / voicemail (as platform-usage.ts).
--   collected  = completed payments received in the range on those accounts (agent-entered and
--                bank paid files; bank_confirmed / duplicate rows are not 'completed').
--   ptps_due / ptps_kept = PTPs (outcome 'promised', or Partially Paid with a balance date)
--                whose due date is in the range and before today; kept = a completed payment on
--                the account between the promise and the end of its due date. One per
--                account + due date.
--   esc_manager / esc_admin = missed commitments escalated in the range; admin = still open the
--                next day, i.e. the manager did not get it resolved.
--   agents, signed_in / idle = agents on the manager's teams, time from agent_day_stats
--                (finished days only — today is not in that table yet).
--   audits     = auditor reviews of the team's calls created in the range, average score, and
--                how many the manager has opened.
--   lookups    = Insights lookups the manager ran in the range and what they cost.
--   own_calls  = calls the manager placed themself.
--   waiting    = retention requests waiting for the manager now, and the oldest one's time.

CREATE OR REPLACE FUNCTION manager_scorecard(p_client uuid, p_from date, p_to date)
RETURNS TABLE (
  manager_id uuid,
  manager_name text,
  is_active boolean,
  portfolios bigint,
  accounts bigint,
  worked bigint,
  calls bigint,
  contacts bigint,
  collected numeric,
  ptps_made bigint,
  ptps_due bigint,
  ptps_kept bigint,
  esc_manager bigint,
  esc_admin bigint,
  agents bigint,
  signed_in_seconds bigint,
  idle_seconds bigint,
  audits bigint,
  audit_avg numeric,
  audits_seen bigint,
  lookups bigint,
  lookup_cost numeric,
  own_calls bigint,
  waiting bigint,
  oldest_waiting timestamptz
)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  WITH bounds AS (
    SELECT (p_from::timestamp AT TIME ZONE 'Asia/Kolkata') AS t0,
           ((p_to + 1)::timestamp AT TIME ZONE 'Asia/Kolkata') AS t1,
           (now() AT TIME ZONE 'Asia/Kolkata')::date AS today
  ),
  owned AS (
    SELECT p.id, COALESCE(t.manager_id, p.manager_id) AS manager_id,
           (p.closed_at IS NULL AND (p.end_date IS NULL OR p.end_date >= b.today)) AS live
    FROM portfolios p
    LEFT JOIN teams t ON t.id = p.team_id
    CROSS JOIN bounds b
    WHERE p.client_id = p_client AND p.deleted_at IS NULL
      AND COALESCE(t.manager_id, p.manager_id) IS NOT NULL
  ),
  acct AS (
    SELECT d.id, o.manager_id, o.live
    FROM debtors d JOIN owned o ON o.id = d.portfolio_id
  ),
  calls_in AS (
    SELECT c.debtor_id, c.outcome, c.created_at, c.promise_date, c.balance_date, a.manager_id
    FROM call_logs c
    JOIN acct a ON a.id = c.debtor_id
    CROSS JOIN bounds b
    WHERE c.created_at >= b.t0 AND c.created_at < b.t1
      AND c.dial_mode IS DISTINCT FROM 'no_call'
  ),
  call_stats AS (
    SELECT manager_id, COUNT(*) AS calls,
           COUNT(*) FILTER (WHERE outcome IS NOT NULL AND outcome NOT IN ('no_answer', 'voicemail')) AS contacts,
           COUNT(*) FILTER (WHERE outcome = 'promised' OR (outcome = 'partial_paid' AND balance_date IS NOT NULL)) AS ptps_made
    FROM calls_in GROUP BY 1
  ),
  book AS (
    SELECT a.manager_id, COUNT(*) AS accounts,
           COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM calls_in ci WHERE ci.debtor_id = a.id)) AS worked
    FROM acct a WHERE a.live GROUP BY 1
  ),
  pay AS (
    SELECT a.manager_id, SUM(pm.amount) AS collected
    FROM payments pm JOIN acct a ON a.id = pm.debtor_id CROSS JOIN bounds b
    WHERE pm.status = 'completed' AND pm.received_at >= b.t0 AND pm.received_at < b.t1
    GROUP BY 1
  ),
  promises AS (
    -- Every promise due in the range, whenever it was made (a PTP made last month and due
    -- this week is judged this week).
    SELECT DISTINCT ON (c.debtor_id, due) c.debtor_id, a.manager_id, c.created_at,
           CASE WHEN c.outcome = 'promised' THEN c.promise_date ELSE c.balance_date END AS due
    FROM call_logs c JOIN acct a ON a.id = c.debtor_id CROSS JOIN bounds b
    WHERE (c.outcome = 'promised' AND c.promise_date BETWEEN p_from AND LEAST(p_to, b.today - 1))
       OR (c.outcome = 'partial_paid' AND c.balance_date BETWEEN p_from AND LEAST(p_to, b.today - 1))
    ORDER BY c.debtor_id, due, c.created_at
  ),
  ptp_stats AS (
    SELECT pr.manager_id, COUNT(*) AS ptps_due,
           COUNT(*) FILTER (WHERE EXISTS (
             SELECT 1 FROM payments pm
             WHERE pm.debtor_id = pr.debtor_id AND pm.status = 'completed'
               AND pm.received_at >= pr.created_at
               AND pm.received_at < ((pr.due + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
           )) AS ptps_kept
    FROM promises pr GROUP BY 1
  ),
  esc AS (
    SELECT a.manager_id,
           COUNT(*) FILTER (WHERE e.level = 'manager') AS esc_manager,
           COUNT(*) FILTER (WHERE e.level = 'admin') AS esc_admin
    FROM ptp_escalations e JOIN acct a ON a.id = e.debtor_id CROSS JOIN bounds b
    WHERE e.escalated_at >= b.t0 AND e.escalated_at < b.t1
    GROUP BY 1
  ),
  team_people AS (
    SELECT DISTINCT t.manager_id, ta.agent_id
    FROM teams t
    JOIN team_agents ta ON ta.team_id = t.id
    JOIN agents ag ON ag.id = ta.agent_id
    WHERE t.client_id = p_client AND t.manager_id IS NOT NULL
      AND ag.is_active AND ag.role = 'agent'
  ),
  time_stats AS (
    SELECT tp.manager_id, COUNT(DISTINCT tp.agent_id) AS agents,
           COALESCE(SUM(s.signed_in_seconds), 0) AS signed_in_seconds,
           COALESCE(SUM(s.idle_seconds), 0) AS idle_seconds
    FROM team_people tp
    LEFT JOIN agent_day_stats s
      ON s.agent_id = tp.agent_id AND s.day BETWEEN p_from AND p_to AND s.presence_recorded
    GROUP BY 1
  ),
  audit_stats AS (
    SELECT ca.manager_id, COUNT(*) AS audits, AVG(ca.final_percent) AS audit_avg,
           COUNT(*) FILTER (WHERE ca.manager_seen_at IS NOT NULL) AS audits_seen
    FROM call_audits ca CROSS JOIN bounds b
    WHERE ca.client_id = p_client AND ca.created_at >= b.t0 AND ca.created_at < b.t1
    GROUP BY 1
  ),
  lookup_stats AS (
    SELECT tr.requested_by AS manager_id, COUNT(*) AS lookups,
           COALESCE(SUM(tr.cost) FILTER (WHERE tr.billable), 0) AS lookup_cost
    FROM debtor_traces tr CROSS JOIN bounds b
    WHERE tr.client_id = p_client AND tr.created_at >= b.t0 AND tr.created_at < b.t1
      AND tr.state = 'done'
    GROUP BY 1
  ),
  own AS (
    SELECT c.agent_id AS manager_id, COUNT(*) AS own_calls
    FROM call_logs c CROSS JOIN bounds b
    JOIN agents ag ON ag.id = c.agent_id
    WHERE ag.client_id = p_client AND ag.role = 'manager'
      AND c.created_at >= b.t0 AND c.created_at < b.t1
      AND c.dial_mode IS DISTINCT FROM 'no_call'
    GROUP BY 1
  ),
  waiting AS (
    SELECT o.manager_id, COUNT(*) AS waiting, MIN(r.created_at) AS oldest_waiting
    FROM retention_requests r JOIN owned o ON o.id = r.portfolio_id
    WHERE r.status = 'pending_manager'
    GROUP BY 1
  ),
  managers AS (
    -- Active managers, plus anyone who still owns a live portfolio (e.g. a deactivated manager
    -- whose portfolios were never handed over — they should show up, not vanish).
    SELECT ag.id, ag.name, ag.is_active
    FROM agents ag
    WHERE ag.client_id = p_client
      AND ((ag.role = 'manager' AND ag.is_active)
           OR ag.id IN (SELECT o.manager_id FROM owned o WHERE o.live))
  )
  SELECT m.id, m.name, m.is_active,
         (SELECT COUNT(*) FROM owned o WHERE o.manager_id = m.id AND o.live),
         COALESCE(bk.accounts, 0), COALESCE(bk.worked, 0),
         COALESCE(cs.calls, 0), COALESCE(cs.contacts, 0),
         COALESCE(py.collected, 0),
         COALESCE(cs.ptps_made, 0), COALESCE(ps.ptps_due, 0), COALESCE(ps.ptps_kept, 0),
         COALESCE(es.esc_manager, 0), COALESCE(es.esc_admin, 0),
         COALESCE(ts.agents, 0), COALESCE(ts.signed_in_seconds, 0), COALESCE(ts.idle_seconds, 0),
         COALESCE(au.audits, 0), au.audit_avg, COALESCE(au.audits_seen, 0),
         COALESCE(lk.lookups, 0), COALESCE(lk.lookup_cost, 0),
         COALESCE(ow.own_calls, 0),
         COALESCE(w.waiting, 0), w.oldest_waiting
  FROM managers m
  LEFT JOIN book bk ON bk.manager_id = m.id
  LEFT JOIN call_stats cs ON cs.manager_id = m.id
  LEFT JOIN pay py ON py.manager_id = m.id
  LEFT JOIN ptp_stats ps ON ps.manager_id = m.id
  LEFT JOIN esc es ON es.manager_id = m.id
  LEFT JOIN time_stats ts ON ts.manager_id = m.id
  LEFT JOIN audit_stats au ON au.manager_id = m.id
  LEFT JOIN lookup_stats lk ON lk.manager_id = m.id
  LEFT JOIN own ow ON ow.manager_id = m.id
  LEFT JOIN waiting w ON w.manager_id = m.id
  ORDER BY m.name;
$$;

REVOKE ALL ON FUNCTION manager_scorecard(uuid, date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION manager_scorecard(uuid, date, date) TO service_role;
