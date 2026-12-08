-- Daily fresh number (user, 2026-12-08). On top of its regular numbers, each company holds its own
-- set of about 10 ROTATION numbers. Each day ONE of them is the company's fresh number for Manual
-- Dial; the rest are not used for outgoing calls that day. They stay with the company the whole
-- time, so a borrower calling one back always reaches that company.
--
--   rotation            — this number belongs to the company's daily set (set by a superadmin on
--                         Numbers & Lines). Never also a Manual Dial number or on a portfolio.
--   rotation_active_on  — the IST day it was last the fresh number. Today's date = in use today.
--                         The morning job (telephony/daily-number.server.ts) picks the one that
--                         has rested longest. Rules: telephony/did-rules.ts.

ALTER TABLE telephony_dids ADD COLUMN IF NOT EXISTS rotation BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE telephony_dids ADD COLUMN IF NOT EXISTS rotation_active_on DATE;

ALTER TABLE telephony_dids DROP CONSTRAINT IF EXISTS telephony_dids_rotation_not_manual;
ALTER TABLE telephony_dids ADD CONSTRAINT telephony_dids_rotation_not_manual
  CHECK (NOT (rotation AND manual));

CREATE INDEX IF NOT EXISTS telephony_dids_rotation_idx
  ON telephony_dids (client_id, rotation_active_on) WHERE rotation;
