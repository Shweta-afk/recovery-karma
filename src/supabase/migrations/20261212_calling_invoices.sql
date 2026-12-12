-- Calling invoices (user, 2026-12-12): a monthly invoice for calling services — agent seats,
-- admin/manager seats, call-recording storage, calling numbers (DIDs) and daily fresh numbers.
-- Issued from Superadmin → Invoices → Calls (company-invoices-card.tsx) through createInvoice.
--
-- 1. invoices.kind gains 'calling'; like 'monthly' it is for one month (period_month), and a
--    company has at most one live calling invoice per month.
-- 2. client_price_lists.calling_prices: the company's calling prices, jsonb
--    {agentSeat, staffSeat, storagePerGb, perNumber, perFreshNumber} (rupees before GST).
-- 3. company_recording_bytes(client): bytes of call recordings SamvadX currently keeps for the
--    company (telephony_calls rows with recording_status 'stored'). Service role only.
--
-- No RLS policy changes; invoices, client_price_lists and telephony_calls stay server-only.

ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_kind_check;
ALTER TABLE invoices ADD CONSTRAINT invoices_kind_check
  CHECK (kind IN ('insights_topup', 'setup', 'monthly', 'calling'));

ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_period_month_check;
ALTER TABLE invoices ADD CONSTRAINT invoices_period_month_check
  CHECK ((kind IN ('monthly', 'calling')) = (period_month IS NOT NULL)
         AND (period_month IS NULL OR period_month ~ '^\d{4}-(0[1-9]|1[0-2])$'));

CREATE UNIQUE INDEX IF NOT EXISTS invoices_calling_once
  ON invoices (client_id, period_month) WHERE kind = 'calling' AND status <> 'cancelled';

ALTER TABLE client_price_lists
  ADD COLUMN IF NOT EXISTS calling_prices JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE OR REPLACE FUNCTION company_recording_bytes(p_client_id UUID)
  RETURNS BIGINT
  LANGUAGE plpgsql
  STABLE
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    total BIGINT;
  BEGIN
    SELECT COALESCE(SUM(recording_bytes), 0)::BIGINT INTO total
      FROM telephony_calls
     WHERE client_id = p_client_id
       AND recording_status = 'stored';
    RETURN total;
  END; $$;

REVOKE ALL ON FUNCTION company_recording_bytes(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION company_recording_bytes(UUID) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION company_recording_bytes(UUID) TO service_role;
