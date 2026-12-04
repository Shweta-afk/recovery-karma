-- Superadmin → company → Controls (user, 2026-12-01): block a company, close it (erased after a
-- waiting period unless restored), pause single services, and raise questions to its admins.
-- See src/lib/company-controls.ts and company-controls.server.ts.

-- Block / close state on the company row.
ALTER TABLE public.clients
  ADD COLUMN IF NOT EXISTS blocked_at timestamptz,
  ADD COLUMN IF NOT EXISTS blocked_reason text,
  ADD COLUMN IF NOT EXISTS closed_at timestamptz,
  ADD COLUMN IF NOT EXISTS closed_reason text,
  ADD COLUMN IF NOT EXISTS erase_after date,
  ADD COLUMN IF NOT EXISTS erased_at timestamptz;

-- Services a superadmin has switched off for one company. A row = paused.
-- check:sql server-only: client_service_pauses
CREATE TABLE IF NOT EXISTS public.client_service_pauses (
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  service text NOT NULL CHECK (service IN ('calling', 'insights', 'uploads', 'downloads')),
  reason text,
  paused_at timestamptz NOT NULL DEFAULT now(),
  paused_by text,
  PRIMARY KEY (client_id, service)
);
ALTER TABLE public.client_service_pauses ENABLE ROW LEVEL SECURITY;
GRANT ALL ON public.client_service_pauses TO service_role;

-- Questions SamvadX raises with a company, and the replies. Server-only: every read and write
-- goes through company-controls.server.ts.
-- check:sql server-only: company_questions
CREATE TABLE IF NOT EXISTS public.company_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  subject text NOT NULL,
  -- open = waiting for the company; answered = the company replied, waiting for SamvadX; closed.
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'closed')),
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS company_questions_client ON public.company_questions (client_id, updated_at DESC);
ALTER TABLE public.company_questions ENABLE ROW LEVEL SECURITY;
GRANT ALL ON public.company_questions TO service_role;

-- check:sql server-only: company_question_messages
CREATE TABLE IF NOT EXISTS public.company_question_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id uuid NOT NULL REFERENCES public.company_questions(id) ON DELETE CASCADE,
  author_kind text NOT NULL CHECK (author_kind IN ('samvadx', 'company')),
  author_name text,
  author_agent_id uuid REFERENCES public.agents(id) ON DELETE SET NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS company_question_messages_q ON public.company_question_messages (question_id, created_at);
ALTER TABLE public.company_question_messages ENABLE ROW LEVEL SECURITY;
GRANT ALL ON public.company_question_messages TO service_role;

-- "Uploads" paused: new portfolios, new accounts and bank paid-file payments are refused in the
-- database itself, since uploads are written from the browser.
CREATE OR REPLACE FUNCTION public.refuse_paused_upload() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE cid uuid;
  BEGIN
    IF TG_TABLE_NAME = 'payments' THEN
      IF coalesce(NEW.source, '') <> 'bank_reported' THEN RETURN NEW; END IF;
      SELECT d.client_id INTO cid FROM debtors d WHERE d.id = NEW.debtor_id;
    ELSE
      cid := NEW.client_id;
    END IF;
    IF cid IS NOT NULL AND EXISTS (
      SELECT 1 FROM client_service_pauses p WHERE p.client_id = cid AND p.service = 'uploads'
    ) THEN
      RAISE EXCEPTION 'Uploads are paused for this company. Contact SamvadX.'
        USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END; $$;
REVOKE ALL ON FUNCTION public.refuse_paused_upload() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS portfolios_refuse_paused_upload ON public.portfolios;
CREATE TRIGGER portfolios_refuse_paused_upload BEFORE INSERT ON public.portfolios
  FOR EACH ROW EXECUTE FUNCTION public.refuse_paused_upload();
DROP TRIGGER IF EXISTS debtors_refuse_paused_upload ON public.debtors;
CREATE TRIGGER debtors_refuse_paused_upload BEFORE INSERT ON public.debtors
  FOR EACH ROW EXECUTE FUNCTION public.refuse_paused_upload();
DROP TRIGGER IF EXISTS payments_refuse_paused_upload ON public.payments;
CREATE TRIGGER payments_refuse_paused_upload BEFORE INSERT ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.refuse_paused_upload();

-- Erase a CLOSED company's data once its waiting period is over. Keeps SamvadX's own money and
-- tax records (invoices, payments to SamvadX, credit notes, billing details, contracts, wallets
-- and their ledger, the superadmin log) and the company row itself; deletes borrowers, calls,
-- portfolios, teams, lookups and logs; anonymises users (their rows are referenced by the
-- ledgers). Storage files and logins are removed by the server around this call.
-- Refuses unless the company is closed and erase_after has passed.
-- Not SECURITY DEFINER on purpose: run as service_role, which bypasses RLS and is the only role
-- agents_guard_extension lets clear an extension.
CREATE OR REPLACE FUNCTION public.erase_company_data(p_client uuid) RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    c record;
    n_debtors int; n_calls int; n_agents int;
  BEGIN
    SELECT * INTO c FROM clients WHERE id = p_client FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'No such company'; END IF;
    IF c.closed_at IS NULL OR c.erase_after IS NULL OR c.erase_after > (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
      RAISE EXCEPTION 'Company is not closed, or its waiting period has not ended';
    END IF;
    IF c.erased_at IS NOT NULL THEN RETURN jsonb_build_object('already', true); END IF;

    CREATE TEMP TABLE _d ON COMMIT DROP AS SELECT id FROM debtors WHERE client_id = p_client;
    CREATE TEMP TABLE _a ON COMMIT DROP AS SELECT id FROM agents WHERE client_id = p_client;
    SELECT count(*) INTO n_debtors FROM _d;
    SELECT count(*) INTO n_agents FROM _a;

    DELETE FROM call_audits WHERE client_id = p_client;
    DELETE FROM team_audit_reviews WHERE client_id = p_client;
    WITH x AS (
      DELETE FROM call_logs WHERE debtor_id IN (SELECT id FROM _d) OR agent_id IN (SELECT id FROM _a)
      RETURNING 1
    ) SELECT count(*) INTO n_calls FROM x;
    DELETE FROM messages WHERE debtor_id IN (SELECT id FROM _d) OR agent_id IN (SELECT id FROM _a);
    DELETE FROM payments WHERE debtor_id IN (SELECT id FROM _d) OR agent_id IN (SELECT id FROM _a);
    DELETE FROM disputes WHERE debtor_id IN (SELECT id FROM _d);
    DELETE FROM settlement_requests WHERE debtor_id IN (SELECT id FROM _d);
    DELETE FROM ptp_escalations WHERE debtor_id IN (SELECT id FROM _d);
    DELETE FROM retention_requests WHERE debtor_id IN (SELECT id FROM _d);
    DELETE FROM escalations WHERE client_id = p_client;
    DELETE FROM reminders WHERE client_id = p_client;
    DELETE FROM live_calls WHERE client_id = p_client;
    DELETE FROM insight_requests WHERE client_id = p_client;
    DELETE FROM cibil_reports WHERE client_id = p_client;
    DELETE FROM debtor_traces WHERE client_id = p_client;
    DELETE FROM insights_manual_lookups WHERE client_id = p_client;
    DELETE FROM insights_export_requests WHERE client_id = p_client;
    DELETE FROM do_not_call WHERE client_id = p_client;
    DELETE FROM telephony_calls WHERE client_id = p_client;
    DELETE FROM telephony_refusals WHERE client_id = p_client;
    DELETE FROM monthly_archive_rows WHERE client_id = p_client;
    DELETE FROM monthly_archive_runs WHERE client_id = p_client;
    DELETE FROM dead_account_files WHERE client_id = p_client;
    DELETE FROM saved_archive_files WHERE client_id = p_client;
    DELETE FROM paid_file_uploads WHERE client_id = p_client;
    DELETE FROM data_purge_requests WHERE client_id = p_client;
    DELETE FROM portfolio_agent_targets WHERE client_id = p_client;
    DELETE FROM portfolio_dids WHERE client_id = p_client;
    -- Numbers go back to the pool (history stays in telephony_did_assignments).
    UPDATE telephony_dids SET client_id = NULL, portfolio_id = NULL, manual = false
      WHERE client_id = p_client;
    DELETE FROM debtors WHERE client_id = p_client;
    UPDATE portfolios SET replaces_portfolio_id = NULL WHERE client_id = p_client;
    DELETE FROM portfolios WHERE client_id = p_client;
    DELETE FROM team_agents WHERE agent_id IN (SELECT id FROM _a)
      OR team_id IN (SELECT id FROM teams WHERE client_id = p_client);
    DELETE FROM teams WHERE client_id = p_client;
    DELETE FROM agent_status_log WHERE client_id = p_client;
    DELETE FROM agent_day_stats WHERE client_id = p_client;
    DELETE FROM agent_day_stats_runs WHERE client_id = p_client;
    DELETE FROM notifications WHERE client_id = p_client;
    DELETE FROM mapping_templates WHERE client_id = p_client;
    DELETE FROM report_email_schedules WHERE client_id = p_client;
    DELETE FROM report_email_lists WHERE client_id = p_client;
    DELETE FROM report_email_log WHERE client_id = p_client;
    DELETE FROM skycrm_users WHERE client_id = p_client;
    DELETE FROM client_service_pauses WHERE client_id = p_client;

    UPDATE agents SET
      name = 'Erased user',
      email = 'erased+' || id::text || '@erased.invalid',
      agent_phone = NULL,
      contact_phone = NULL,
      agent_extension = NULL,
      auth_user_id = NULL,
      is_active = false
    WHERE client_id = p_client;

    UPDATE clients SET erased_at = now() WHERE id = p_client;
    RETURN jsonb_build_object('debtors', n_debtors, 'calls', n_calls, 'users', n_agents);
  END; $$;
REVOKE ALL ON FUNCTION public.erase_company_data(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.erase_company_data(uuid) TO service_role;
