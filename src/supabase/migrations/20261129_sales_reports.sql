-- Sales reports (user, 2026-11-29, phase 4). Two columns the reports need to be honest:
--
-- sales_leads.furthest_stage — the furthest pipeline stage a lead ever reached. A lost lead's
--   current stage is just "lost", so without this the funnel couldn't say how far it got.
--   Never 'lost'; kept by the server (furthestAfter in src/lib/sales/sales-rules.ts) on every
--   stage change. Backfill: there were no leads when this was written (2026-11-29), so the
--   current stage (or 'new' for a lost lead) is exact.
-- sales_activities.actor_sales_id — which salesperson logged a timeline entry, so per-person
--   activity counts don't depend on matching names. NULL for system entries (website form,
--   demo feedback form) and for superadmins.

ALTER TABLE sales_leads ADD COLUMN IF NOT EXISTS furthest_stage TEXT NOT NULL DEFAULT 'new';
ALTER TABLE sales_leads DROP CONSTRAINT IF EXISTS sales_leads_furthest_stage_check;
ALTER TABLE sales_leads ADD CONSTRAINT sales_leads_furthest_stage_check
  CHECK (furthest_stage IN ('new', 'contacted', 'demo_booked', 'demo_done', 'proposal', 'negotiation', 'won'));
UPDATE sales_leads SET furthest_stage = stage WHERE stage <> 'lost' AND furthest_stage = 'new';

ALTER TABLE sales_activities ADD COLUMN IF NOT EXISTS actor_sales_id UUID REFERENCES sales_users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS sales_activities_actor_idx ON sales_activities (actor_sales_id, occurred_at DESC);
