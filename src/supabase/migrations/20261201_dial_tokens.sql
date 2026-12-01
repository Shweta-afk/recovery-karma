-- A dial the browser gave up on must never ring late (2026-12-01). Each single call carries a
-- one-time token; when the browser stops waiting (20 s) it records the token here, and the server
-- refuses to place it (or ends it if it was already placed). During server restarts dial requests
-- were held for up to 2 minutes and then placed while the agent's screen showed another borrower.
-- See src/lib/telephony/server.ts (startCall, abandonDial) and telephony/abandon-rules.ts.

ALTER TABLE public.telephony_calls ADD COLUMN IF NOT EXISTS dial_token text;
CREATE INDEX IF NOT EXISTS telephony_calls_dial_token ON public.telephony_calls (dial_token)
  WHERE dial_token IS NOT NULL;

-- check:sql server-only: telephony_dial_abandons
CREATE TABLE IF NOT EXISTS public.telephony_dial_abandons (
  token text PRIMARY KEY,
  client_id uuid REFERENCES public.clients(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.telephony_dial_abandons ENABLE ROW LEVEL SECURITY;
GRANT ALL ON public.telephony_dial_abandons TO service_role;
