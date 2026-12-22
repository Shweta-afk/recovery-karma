-- Several AI lines (2026-12-22): the queue may have one account "calling" per AI line. The bridge
-- (bridgeFreeLines) and the queue's MAX_CALLING decide how many; one open row per borrower stays.
DROP INDEX IF EXISTS public.ai_call_queue_one_calling;
