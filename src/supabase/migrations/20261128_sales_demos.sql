-- Sales demos + demo feedback (user, 2026-11-28, phase 2). Scheduled demos of SamvadX for a
-- lead; on the day they happen a feedback link is emailed to each attendee (no login, 14-day
-- token) so we hear how it went in their own words.
--
-- One demo belongs to one lead. Attendees (name + email) are kept as a small jsonb list rather
-- than yet another table — they are not a user record, just the people who'll come. The
-- `outcome` fields (interest_level, objections, next step, notes) are the presenter's own
-- write-up, separate from the attendee feedback captured in sales_demo_feedback.
--
-- Server-only, like every other sales table.

-- check:sql server-only: sales_demos
CREATE TABLE IF NOT EXISTS sales_demos (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id           UUID NOT NULL REFERENCES sales_leads(id) ON DELETE CASCADE,
  scheduled_at      TIMESTAMPTZ NOT NULL,
  duration_minutes  INTEGER NOT NULL DEFAULT 30
                      CHECK (duration_minutes BETWEEN 10 AND 240),
  meeting_link      TEXT,
  location          TEXT,
  presenter_id      UUID REFERENCES sales_users(id) ON DELETE SET NULL,
  attendees         JSONB NOT NULL DEFAULT '[]'::jsonb,
  status            TEXT NOT NULL DEFAULT 'scheduled'
                      CHECK (status IN ('scheduled', 'done', 'no_show', 'cancelled')),
  interest_level    TEXT CHECK (interest_level IN ('hot', 'warm', 'cold', 'none')),
  objections        TEXT,
  next_step         TEXT CHECK (next_step IN ('trial', 'proposal', 'another_demo', 'not_now', 'signed')),
  notes             TEXT,
  created_by_name   TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  done_at           TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS sales_demos_lead_idx ON sales_demos (lead_id, scheduled_at DESC);
CREATE INDEX IF NOT EXISTS sales_demos_sched_idx ON sales_demos (scheduled_at);
CREATE INDEX IF NOT EXISTS sales_demos_status_idx ON sales_demos (status, scheduled_at);

-- One feedback row per attendee of a demo. The TOKEN is what goes in the emailed link; it is
-- long and random, so we store a lookup index on it. No RLS policy — the public endpoint reads
-- and writes the row by token through the service-role client, nothing else does.
-- check:sql server-only: sales_demo_feedback
CREATE TABLE IF NOT EXISTS sales_demo_feedback (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  demo_id            UUID NOT NULL REFERENCES sales_demos(id) ON DELETE CASCADE,
  attendee_name      TEXT,
  attendee_email     TEXT NOT NULL,
  token              TEXT NOT NULL UNIQUE,
  token_expires_at   TIMESTAMPTZ NOT NULL,
  -- When the invitation email actually left. NULL = not sent yet (the feedback row is created
  -- when mark-done chooses which attendees to ask; sending is best-effort).
  sent_at            TIMESTAMPTZ,
  submitted_at       TIMESTAMPTZ,
  overall_rating     INTEGER CHECK (overall_rating BETWEEN 1 AND 5),
  clarity_rating     INTEGER CHECK (clarity_rating BETWEEN 1 AND 5),
  buy_likelihood     INTEGER CHECK (buy_likelihood BETWEEN 1 AND 10),
  features_of_interest JSONB,
  concerns           TEXT,
  next_step          TEXT CHECK (next_step IN ('trial', 'proposal', 'another_demo', 'not_now')),
  comment            TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS sales_demo_feedback_demo_idx ON sales_demo_feedback (demo_id);

ALTER TABLE sales_demos         ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_demo_feedback ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE sales_demos, sales_demo_feedback FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE sales_demos         TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE sales_demo_feedback TO service_role;
