-- One-off (user, 2026-11-30): apply "the bank's paid file is final" + "no same-day duplicate
-- agent entry" to payments recorded before migrations/20261130_bank_paid_file_is_final.sql.
-- Run by hand ONCE. Originals are copied to payments_bankfinal_backup_20261130 first.
-- Undo: UPDATE payments p SET status = b.status, bank_confirmed_at = NULL, bank_payment_id = NULL
--         FROM payments_bankfinal_backup_20261130 b WHERE b.id = p.id;
CREATE TABLE IF NOT EXISTS payments_bankfinal_backup_20261130 AS SELECT * FROM payments WHERE false;
ALTER TABLE payments_bankfinal_backup_20261130 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON payments_bankfinal_backup_20261130 FROM anon, authenticated;

WITH p AS (
  SELECT p.id, p.amount, p.status, p.received_at, p.created_at, p.debtor_id,
         coalesce(p.source, 'agent') src, d.client_id, lower(trim(d.loan_reference)) lr
    FROM payments p JOIN debtors d ON d.id = p.debtor_id),
bank AS (  -- latest bank row per loan
  SELECT DISTINCT ON (client_id, lr) client_id, lr, id bank_id, created_at last_bank
    FROM p WHERE src = 'bank_reported' AND lr <> '' ORDER BY client_id, lr, created_at DESC),
conf AS (  -- agent payments entered before the bank reported the loan
  SELECT p.id, b.bank_id FROM p JOIN bank b USING (client_id, lr)
   WHERE p.src <> 'bank_reported' AND p.status = 'completed' AND p.received_at <= b.last_bank),
dup AS (
  SELECT id FROM (
    SELECT p.id, row_number() OVER (
             PARTITION BY debtor_id, amount, (received_at AT TIME ZONE 'Asia/Kolkata')::date
             ORDER BY created_at, id) rn
      FROM p WHERE src <> 'bank_reported' AND status = 'completed') x
   WHERE rn > 1 AND id NOT IN (SELECT id FROM conf)),
bk AS (
  INSERT INTO payments_bankfinal_backup_20261130
  SELECT * FROM payments WHERE id IN (SELECT id FROM conf UNION SELECT id FROM dup)
  RETURNING id),
c AS (
  UPDATE payments x SET status = 'bank_confirmed', bank_confirmed_at = now(), bank_payment_id = conf.bank_id
    FROM conf WHERE x.id = conf.id RETURNING x.amount),
d AS (
  UPDATE payments x SET status = 'duplicate' WHERE x.id IN (SELECT id FROM dup) RETURNING x.amount)
SELECT (SELECT count(*) FROM bk) backed_up,
       (SELECT count(*) FROM c) bank_confirmed, (SELECT sum(amount) FROM c) bank_confirmed_amt,
       (SELECT count(*) FROM d) duplicates, (SELECT sum(amount) FROM d) duplicate_amt;
