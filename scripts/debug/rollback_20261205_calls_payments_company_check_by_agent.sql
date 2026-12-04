-- Rollback for migrations/20261205_calls_payments_company_check_by_agent.sql: the two policies as
-- they were live on 2026-12-04 (pg_policies). Kept out of migrations/ so no runner applies it.
SET lock_timeout = '3s';

ALTER POLICY call_logs_select ON call_logs
  USING (
    (
      debtor_id IN (SELECT auth_client_debtor_ids())
      OR (debtor_id IS NULL AND agent_id IN (SELECT auth_client_agent_ids()))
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
    debtor_id IN (SELECT auth_client_debtor_ids())
    AND (
      (SELECT auth_role()) = 'admin'
      OR agent_id = (SELECT auth_agent_id())
      OR ((SELECT auth_role()) = 'manager' AND agent_id IN (SELECT auth_visible_agent_ids()))
      OR (agent_id IS NULL AND debtor_id IN (SELECT auth_visible_debtor_ids()))
    )
  );
