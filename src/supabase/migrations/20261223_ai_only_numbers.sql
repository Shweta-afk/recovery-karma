-- Numbers kept for the AI alone (user, 2026-12-23). A superadmin gives a company some of its numbers
-- for AI calls (Numbers & Lines, "For AI only"). AI calls go out on these and nothing else, and
-- nobody's Manual Dial, portfolio or daily fresh number is ever one of them, so a number marked as
-- spam because of AI calls never costs an agent theirs. The company's admin sees them and sets how
-- many calls a day each may make (daily_cap; a hard stop for the AI).
-- Rules: telephony/did-rules.ts (kind "ai").

ALTER TABLE telephony_dids ADD COLUMN IF NOT EXISTS ai_only BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE telephony_dids DROP CONSTRAINT IF EXISTS telephony_dids_ai_only_alone;
ALTER TABLE telephony_dids ADD CONSTRAINT telephony_dids_ai_only_alone
  CHECK (NOT (ai_only AND (manual OR rotation)));

-- A number leaving its company (taken back, moved, or the company erased) is not the AI's any more.
CREATE OR REPLACE FUNCTION telephony_dids_clear_ai_only()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.client_id IS DISTINCT FROM OLD.client_id THEN
    NEW.ai_only := false;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION telephony_dids_clear_ai_only() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS telephony_dids_clear_ai_only ON telephony_dids;
CREATE TRIGGER telephony_dids_clear_ai_only
  BEFORE UPDATE OF client_id ON telephony_dids
  FOR EACH ROW EXECUTE FUNCTION telephony_dids_clear_ai_only();
