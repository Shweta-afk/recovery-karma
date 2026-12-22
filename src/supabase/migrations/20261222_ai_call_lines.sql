-- Several AI lines at once (user, 2026-12-22): the extension of the line each AI call went out on,
-- so each line keeps its own one-call-at-a-time and its gap after a call. NULL = a call from before
-- there were lines (it was on the first line). ai_calls stays server-only; no grant or policy changes.
ALTER TABLE public.ai_calls ADD COLUMN IF NOT EXISTS bridge_line text;
