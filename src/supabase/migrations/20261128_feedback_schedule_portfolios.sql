-- Feedback schedules can be limited to chosen portfolios (user, 2026-11-28): e.g. an "AU" schedule
-- sends only the AU portfolios' Feedback Files to the AU bank's list, in one email. Empty = every
-- open portfolio, one email per team (the behaviour before this column).
ALTER TABLE report_email_schedules
  ADD COLUMN IF NOT EXISTS portfolio_ids UUID[] NOT NULL DEFAULT '{}';
