-- Calls and payments: check the company through the (short) list of its agents instead of the
-- (168,000-long) list of its borrowers.
--
-- call_logs_select and payments_select built auth_client_debtor_ids() for every query just to ask
-- "is this row my company's?". Measured live on 2026-12-04, each read ~60-90 ms, 2-16 ms after
-- (payments for an admin: 55 ms). Every row with an agent belongs to that agent's company (0
-- exceptions in either table that day); rows with no agent keep the borrower check.
--
-- WHO SEES WHAT DOES NOT CHANGE: both predicates were compared row by row for 16 users (admins,
-- managers, agents, an auditor; 3 companies), 0 differences. Run
-- scripts/debug/rls-visibility-fingerprint.sql before and after applying anyway.
-- Rollback: scripts/debug/rollback_20261205_calls_payments_company_check_by_agent.sql.
--
-- ALTER POLICY takes a brief exclusive lock: apply outside calling hours.
SET LOCAL lock_timeout = '3s';

ALTER POLICY call_logs_select ON call_logs
  USING (
    (
      agent_id IN (SELECT auth_client_agent_ids())
      OR (agent_id IS NULL AND debtor_id IN (SELECT auth_client_debtor_ids()))
    )
    AND (
      (SELECT auth_role()) = 'admin'
      OR agent_id = (SELECT auth_agent_id())
      OR (
        (SELECT auth_role()) = 'manager'
        AND debtor_id IS NULL
        AND agent_id IN (SELECT auth_visible_agent_ids())
      )
      OR debtor_id IN (SELECT auth_visible_debtor_ids())
    )
  );

ALTER POLICY payments_select ON payments
  USING (
    (
      agent_id IN (SELECT auth_client_agent_ids())
      AND (
        (SELECT auth_role()) = 'admin'
        OR agent_id = (SELECT auth_agent_id())
        OR (
          (SELECT auth_role()) = 'manager'
          AND agent_id IN (SELECT auth_visible_agent_ids())
        )
      )
    )
    OR (
      agent_id IS NULL
      AND (
        ((SELECT auth_role()) = 'admin' AND debtor_id IN (SELECT auth_client_debtor_ids()))
        OR debtor_id IN (SELECT auth_visible_debtor_ids())
      )
    )
  );
