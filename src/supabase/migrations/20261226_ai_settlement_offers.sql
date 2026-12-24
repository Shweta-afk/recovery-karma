-- Settlement amounts for the AI, set in SamvadX (user, 2026-12-24): a box on the borrower's page and an
-- Excel upload per portfolio. A row here wins over the bank file's "Settlement Offer" column; amount
-- NULL = "no offer", even when the file has one. Server-only (src/lib/settlement-offers.server.ts).
-- erase_company_data needs no change: deleting a company's borrowers deletes these rows with them.

-- check:sql server-only: ai_settlement_offers
CREATE TABLE IF NOT EXISTS public.ai_settlement_offers (
  debtor_id uuid PRIMARY KEY REFERENCES public.debtors(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  portfolio_id uuid NOT NULL REFERENCES public.portfolios(id) ON DELETE CASCADE,
  -- The lowest amount accepted, in rupees.
  amount numeric(14, 2) CHECK (amount > 0),
  set_by uuid REFERENCES public.agents(id) ON DELETE SET NULL,
  set_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_settlement_offers_portfolio
  ON public.ai_settlement_offers (portfolio_id);

ALTER TABLE public.ai_settlement_offers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_settlement_offers FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ai_settlement_offers TO service_role;
