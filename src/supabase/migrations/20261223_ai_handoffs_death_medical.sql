-- The AI now asks for a death certificate or a medical document, which a person must follow up
-- (user, 2026-12-23), so those accounts go on the "Give to an agent" list too.
ALTER TABLE public.ai_handoffs DROP CONSTRAINT IF EXISTS ai_handoffs_reason_check;
ALTER TABLE public.ai_handoffs ADD CONSTRAINT ai_handoffs_reason_check
  CHECK (reason IN ('settlement', 'callback', 'dispute', 'paid', 'death', 'medical'));
