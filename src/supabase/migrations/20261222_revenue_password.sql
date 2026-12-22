-- A password on Superadmin -> Revenue (user, 2026-12-22: "only people who know the password should
-- be able to look at revenue"). One row per locked page; the password is stored only as a salted
-- scrypt hash (page-lock-crypto.server.ts). No row = the page stays locked for everyone.
-- check:sql server-only: superadmin_page_locks
CREATE TABLE IF NOT EXISTS public.superadmin_page_locks (
  page text PRIMARY KEY CHECK (page IN ('revenue')),
  password_hash text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
ALTER TABLE public.superadmin_page_locks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.superadmin_page_locks FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.superadmin_page_locks TO service_role;
