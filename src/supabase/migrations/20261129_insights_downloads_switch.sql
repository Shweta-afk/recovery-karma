-- Per-company switch: may this company download Insights data at all (borrower PDFs, CIBIL
-- report files, the Lookup-by-Loan-ID Excel)? Superadmin sets it on the company page.
-- Default true keeps today's behaviour; off = every download is refused by the server.
ALTER TABLE profilex_settings
  ADD COLUMN IF NOT EXISTS downloads_allowed boolean NOT NULL DEFAULT true;
