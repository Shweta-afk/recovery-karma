-- Calling tracker (user, 2026-12-18): the blocks of extensions and queues SkyCRM has given us,
-- so Superadmin → Calling Tracker can list every one of them, held or free. Extensions and
-- queues have no table of their own; only these ranges are stored. telephony_platform is the
-- one-row, server-only platform settings table, so no grant or policy changes.
ALTER TABLE public.telephony_platform
  ADD COLUMN IF NOT EXISTS extension_from integer NOT NULL DEFAULT 8601,
  ADD COLUMN IF NOT EXISTS extension_to integer NOT NULL DEFAULT 8669,
  ADD COLUMN IF NOT EXISTS queue_from integer NOT NULL DEFAULT 3101,
  ADD COLUMN IF NOT EXISTS queue_to integer NOT NULL DEFAULT 3120;

ALTER TABLE public.telephony_platform DROP CONSTRAINT IF EXISTS telephony_platform_tracker_ranges;
ALTER TABLE public.telephony_platform
  ADD CONSTRAINT telephony_platform_tracker_ranges CHECK (
    extension_from > 0 AND extension_from <= extension_to AND extension_to - extension_from < 2000
    AND queue_from > 0 AND queue_from <= queue_to AND queue_to - queue_from < 2000
  );
