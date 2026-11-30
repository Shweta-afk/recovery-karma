-- Sales portal phase 3 (user, 2026-11-29): clients, invoice requests, product-update emails.
--
-- A won lead is linked to its company with sales_leads.client_id (already there since phase 1).
-- Salespeople see their own clients' usage and invoices (number, date, amount, paid or not) but
-- never payments, credit notes, wallets or our costs. They cannot issue an invoice: they ASK for
-- one (sales_invoice_requests) and a superadmin issues it from the usual billing screens.
--
-- Product updates: one campaign = one email sent to a chosen audience (client admins, leads by
-- stage). Every recipient row carries its own unsubscribe token; anyone who unsubscribes is kept
-- in sales_unsubscribes and skipped by every later campaign.
--
-- All server-only, like every other sales table.

-- check:sql server-only: sales_invoice_requests
CREATE TABLE IF NOT EXISTS sales_invoice_requests (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id       UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  lead_id         UUID REFERENCES sales_leads(id) ON DELETE SET NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('setup', 'monthly', 'insights_topup', 'other')),
  amount          NUMERIC(14, 2) CHECK (amount IS NULL OR amount >= 0),
  -- "YYYY-MM" for a monthly invoice.
  period_month    TEXT CHECK (period_month IS NULL OR period_month ~ '^\d{4}-\d{2}$'),
  note            TEXT,
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'issued', 'declined')),
  requested_by    UUID REFERENCES sales_users(id) ON DELETE SET NULL,
  requested_by_name TEXT,
  decided_by      UUID REFERENCES superadmins(id) ON DELETE SET NULL,
  decided_at      TIMESTAMPTZ,
  decision_note   TEXT,
  invoice_id      UUID REFERENCES invoices(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS sales_invoice_requests_status_idx ON sales_invoice_requests (status, created_at DESC);
CREATE INDEX IF NOT EXISTS sales_invoice_requests_client_idx ON sales_invoice_requests (client_id, created_at DESC);

-- check:sql server-only: sales_campaigns
CREATE TABLE IF NOT EXISTS sales_campaigns (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  subject         TEXT NOT NULL,
  body            TEXT NOT NULL,
  -- What was picked, for the record: {"kind": "clients"|"leads", "clientIds": [...], "stages": [...]}
  audience        JSONB NOT NULL,
  status          TEXT NOT NULL DEFAULT 'sending' CHECK (status IN ('sending', 'sent', 'failed')),
  recipients      INTEGER NOT NULL DEFAULT 0,
  sent_count      INTEGER NOT NULL DEFAULT 0,
  skipped_unsubscribed INTEGER NOT NULL DEFAULT 0,
  created_by_sales UUID REFERENCES sales_users(id) ON DELETE SET NULL,
  created_by_superadmin UUID REFERENCES superadmins(id) ON DELETE SET NULL,
  created_by_name TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS sales_campaigns_created_idx ON sales_campaigns (created_at DESC);

-- check:sql server-only: sales_campaign_recipients
CREATE TABLE IF NOT EXISTS sales_campaign_recipients (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id     UUID NOT NULL REFERENCES sales_campaigns(id) ON DELETE CASCADE,
  email           TEXT NOT NULL,
  name            TEXT,
  client_id       UUID REFERENCES clients(id) ON DELETE SET NULL,
  lead_id         UUID REFERENCES sales_leads(id) ON DELETE SET NULL,
  unsubscribe_token TEXT NOT NULL UNIQUE,
  sent_at         TIMESTAMPTZ,
  error           TEXT,
  UNIQUE (campaign_id, email)
);
CREATE INDEX IF NOT EXISTS sales_campaign_recipients_campaign_idx ON sales_campaign_recipients (campaign_id);

-- check:sql server-only: sales_unsubscribes
CREATE TABLE IF NOT EXISTS sales_unsubscribes (
  email           TEXT PRIMARY KEY,
  campaign_id     UUID REFERENCES sales_campaigns(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE sales_invoice_requests    ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_campaigns           ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_campaign_recipients ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_unsubscribes        ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE sales_invoice_requests, sales_campaigns, sales_campaign_recipients, sales_unsubscribes
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE sales_invoice_requests    TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE sales_campaigns           TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE sales_campaign_recipients TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE sales_unsubscribes        TO service_role;
