-- The calling service gave us extensions 8601-8662 only (user, 2026-12-23). Extensions above that
-- were handed out once (8666-8669 never registered). Refuse anything above 8662 so it can't be
-- given out again. Applied live 2026-12-23. To release more: raise or drop this constraint.
ALTER TABLE public.agents DROP CONSTRAINT IF EXISTS agents_extension_not_held;
ALTER TABLE public.agents ADD CONSTRAINT agents_extension_not_held
  CHECK (agent_extension IS NULL OR agent_extension !~ '^\s*\d+\s*$' OR trim(agent_extension)::int <= 8662);
COMMENT ON CONSTRAINT agents_extension_not_held ON public.agents IS
  'Only extensions up to 8662 exist on the calling service (Dec 2026). Drop/raise when more are added.';
