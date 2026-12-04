-- Promises and callbacks that are overdue and still open, for the server's missed-commitment alerts
-- (case-alerts.server.ts, 2026-12-04). "Open" is the same rule as effectiveDisposition /
-- computeCaseFollowups in disposition-store.ts, judged over every call on the same loan (a loan
-- uploaded again is a new debtor row): change them together.

CREATE OR REPLACE FUNCTION public.missed_commitments(p_from date, p_today date)
RETURNS TABLE (
  client_id uuid, debtor_id uuid, borrower text, agent_id uuid, agent_name text,
  team_manager uuid, portfolio_manager uuid, kind text, due_date date, amount numeric,
  manager_alerted_at timestamptz, admin_alerted boolean
)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  WITH due AS (
    SELECT l.id, l.debtor_id, l.agent_id, l.created_at,
           CASE WHEN l.outcome = 'callback' THEN 'callback' ELSE 'ptp' END AS kind,
           CASE l.outcome WHEN 'callback' THEN l.callback_date
                          WHEN 'promised' THEN l.promise_date
                          ELSE l.balance_date END AS due_date,
           CASE l.outcome WHEN 'promised' THEN l.promise_amount
                          WHEN 'partial_paid' THEN l.balance_amount END AS amount
      FROM call_logs l
     WHERE (l.outcome = 'callback' AND l.callback_date >= p_from AND l.callback_date < p_today)
        OR (l.outcome = 'promised' AND l.promise_date >= p_from AND l.promise_date < p_today)
        OR (l.outcome = 'partial_paid' AND l.balance_date >= p_from AND l.balance_date < p_today)
  ), live AS (
    SELECT due.*, d.client_id, d.name, d.loan_reference, p.team_id, p.manager_id
      FROM due
      JOIN debtors d ON d.id = due.debtor_id
      JOIN portfolios p ON p.id = d.portfolio_id
      JOIN clients c ON c.id = d.client_id
     WHERE coalesce(d.status, '') NOT IN ('paid', 'removed')
       AND p.closed_at IS NULL AND (p.end_date IS NULL OR p.end_date >= p_today)
       AND c.blocked_at IS NULL AND c.closed_at IS NULL
  ), judged AS (
    SELECT live.*,
      EXISTS (   -- settled, paid or promised again since
        SELECT 1 FROM call_logs x
         WHERE x.debtor_id = ANY (s.ids) AND x.created_at > live.created_at
           AND CASE WHEN live.kind = 'ptp'
                    THEN x.outcome IN ('paid', 'partial_paid', 'settlement', 'promised')
                    ELSE x.outcome NOT IN ('no_answer', 'voicemail') END
      ) AS superseded,
      live.kind = 'callback' AND EXISTS (   -- an earlier promise still rules this account
        SELECT 1 FROM call_logs x
         WHERE x.debtor_id = ANY (s.ids) AND x.created_at < live.created_at
           AND (x.outcome = 'promised' OR (x.outcome = 'partial_paid' AND x.balance_date IS NOT NULL))
           AND NOT EXISTS (
             SELECT 1 FROM call_logs y
              WHERE y.debtor_id = ANY (s.ids) AND y.created_at > x.created_at
                AND y.outcome IN ('paid', 'partial_paid', 'settlement'))
      ) AS under_promise
      FROM live
      CROSS JOIN LATERAL (
        SELECT array_append(array_agg(d2.id), live.debtor_id) AS ids FROM debtors d2
         WHERE d2.client_id = live.client_id AND trim(live.loan_reference) <> ''
           AND lower(trim(d2.loan_reference)) = lower(trim(live.loan_reference))
           AND lower(trim(d2.name)) = lower(trim(live.name))
      ) s
  )
  SELECT DISTINCT ON (j.debtor_id, j.kind, j.due_date)
         j.client_id, j.debtor_id, j.name, j.agent_id, a.name, t.manager_id, j.manager_id,
         j.kind, j.due_date, j.amount,
         (SELECT max(e.escalated_at) FROM ptp_escalations e
           WHERE e.debtor_id = j.debtor_id AND e.ptp_date = j.due_date
             AND e.case_type = j.kind AND e.level = 'manager'),
         EXISTS (SELECT 1 FROM ptp_escalations e
           WHERE e.debtor_id = j.debtor_id AND e.ptp_date = j.due_date
             AND e.case_type = j.kind AND e.level = 'admin')
    FROM judged j
    LEFT JOIN agents a ON a.id = j.agent_id
    LEFT JOIN teams t ON t.id = j.team_id
   WHERE NOT j.superseded AND NOT j.under_promise
   ORDER BY j.debtor_id, j.kind, j.due_date, j.created_at DESC
$$;

REVOKE ALL ON FUNCTION public.missed_commitments(date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.missed_commitments(date, date) TO service_role;
