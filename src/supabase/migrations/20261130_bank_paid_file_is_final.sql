-- The bank's paid file is the final word on a loan (user, 2026-11-30).
--
-- 1. When a bank_reported payment is written for a loan, every agent-entered payment on that
--    loan (any debtor row of the same loan ID in the same company) that is still 'completed'
--    becomes 'bank_confirmed': kept on record, no longer counted, since every total sums
--    status = 'completed' only. Before this an agent's "Paid" and the bank's file counted the same
--    money twice (Nov 2026: ₹8.7 lakh on 52 Axiotta loans).
-- 2. An agent payment identical to one already on the account (same debtor, same amount, same
--    IST day) is not written again ('duplicate' rows are never created; the insert is skipped).
-- Both run in the database so they hold whatever path writes the row (RLS gives managers no
-- UPDATE on payments, hence SECURITY DEFINER).

ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_status_check;
ALTER TABLE payments ADD CONSTRAINT payments_status_check
  CHECK (status = ANY (ARRAY['pending','completed','failed','refunded','bank_confirmed','duplicate']));

ALTER TABLE payments ADD COLUMN IF NOT EXISTS bank_confirmed_at timestamptz;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS bank_payment_id uuid;

CREATE INDEX IF NOT EXISTS debtors_client_loanref_lower_idx
  ON debtors (client_id, lower(trim(loan_reference)));

CREATE OR REPLACE FUNCTION payments_bank_confirms_agent()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_client uuid;
  v_ref text;
BEGIN
  IF NEW.source IS DISTINCT FROM 'bank_reported' THEN RETURN NEW; END IF;
  SELECT client_id, lower(trim(loan_reference)) INTO v_client, v_ref
    FROM debtors WHERE id = NEW.debtor_id;
  IF v_ref IS NULL OR v_ref = '' THEN RETURN NEW; END IF;
  UPDATE payments p
     SET status = 'bank_confirmed', bank_confirmed_at = now(), bank_payment_id = NEW.id
    FROM debtors d
   WHERE d.id = p.debtor_id
     AND d.client_id = v_client
     AND lower(trim(d.loan_reference)) = v_ref
     AND coalesce(p.source, 'agent') <> 'bank_reported'
     AND p.status = 'completed';
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS payments_bank_confirms_agent ON payments;
CREATE TRIGGER payments_bank_confirms_agent
  AFTER INSERT ON payments FOR EACH ROW EXECUTE FUNCTION payments_bank_confirms_agent();

CREATE OR REPLACE FUNCTION payments_skip_duplicate_agent()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF coalesce(NEW.source, 'agent') = 'bank_reported' THEN RETURN NEW; END IF;
  IF EXISTS (
    SELECT 1 FROM payments p
     WHERE p.debtor_id = NEW.debtor_id
       AND coalesce(p.source, 'agent') <> 'bank_reported'
       AND p.amount = NEW.amount
       AND p.status IN ('completed', 'bank_confirmed')
       AND (p.received_at AT TIME ZONE 'Asia/Kolkata')::date
           = (coalesce(NEW.received_at, now()) AT TIME ZONE 'Asia/Kolkata')::date
  ) THEN
    RETURN NULL; -- same money entered twice: keep the first, write nothing
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS payments_skip_duplicate_agent ON payments;
CREATE TRIGGER payments_skip_duplicate_agent
  BEFORE INSERT ON payments FOR EACH ROW EXECUTE FUNCTION payments_skip_duplicate_agent();

REVOKE ALL ON FUNCTION payments_bank_confirms_agent() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION payments_skip_duplicate_agent() FROM PUBLIC, anon, authenticated;
