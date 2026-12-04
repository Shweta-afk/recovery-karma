-- The day the borrower actually paid (user, 2026-12-04): borrowers often pay before the call on
-- which the agent records it. Paid / Partially Paid only; NULL = the day of the call.
-- The payments row carries the same day in received_at.
ALTER TABLE public.call_logs ADD COLUMN IF NOT EXISTS paid_date date;
NOTIFY pgrst, 'reload schema';
