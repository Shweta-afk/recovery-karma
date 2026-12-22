-- What ended a call (2026-12-22). Abhiyanta's Productive Dial calls dropped a few seconds after
-- the borrower answered; the ledger's ended_by only said "agent" (SamvadX sent the hang-up),
-- not which button or what made the browser phone drop. Values: src/lib/telephony/end-source.ts.
-- Server-only table already (no new grants). Nullable: NULL = SamvadX never hung it up (the
-- borrower or the calling service ended it first).
ALTER TABLE public.telephony_calls
  ADD COLUMN IF NOT EXISTS end_source text,
  ADD COLUMN IF NOT EXISTS end_source_at timestamptz;
