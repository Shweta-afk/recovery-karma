-- Calling hours may run until 20:00 IST (user, 2026-11-30, after being told RBI's recovery-call
-- guidance is 08:00–19:00 and choosing to allow 8 pm; compliance for 19:00–20:00 is the user's).
-- Each company's own window still applies; this only raises the platform ceiling.
ALTER TABLE telephony_settings DROP CONSTRAINT IF EXISTS telephony_settings_check;
ALTER TABLE telephony_settings ADD CONSTRAINT telephony_settings_check
  CHECK (call_window_start >= '08:00:00' AND call_window_end <= '20:00:00'
         AND call_window_start < call_window_end);
