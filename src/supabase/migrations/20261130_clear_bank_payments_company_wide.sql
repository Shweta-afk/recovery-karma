-- Paid-file upload clears a loan's earlier bank_reported payments in EVERY portfolio of the
-- company, not only the one the file is uploaded to (user, 2026-11-30): the same loan uploaded
-- into two portfolios had its bank payment counted twice (Aug 2026, ₹1,16,484).
-- Called only by the server (paid-file.server.ts) after it has checked the caller.
CREATE OR REPLACE FUNCTION clear_bank_payments_for_loans(p_client uuid, p_refs text[])
RETURNS TABLE (removed integer, amount numeric)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_removed integer; v_amount numeric;
BEGIN
  WITH del AS (
    DELETE FROM payments p
     USING debtors d
     WHERE d.id = p.debtor_id
       AND d.client_id = p_client
       AND lower(trim(d.loan_reference)) = ANY (p_refs)
       AND p.source = 'bank_reported'
    RETURNING p.amount)
  SELECT count(*)::int, coalesce(sum(del.amount), 0) INTO v_removed, v_amount FROM del;
  RETURN QUERY SELECT v_removed, v_amount;
END $$;

REVOKE ALL ON FUNCTION clear_bank_payments_for_loans(uuid, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION clear_bank_payments_for_loans(uuid, text[]) TO service_role;
