-- Four AI lines live (2026-12-22 ~16:20 IST): the gateway registered 8612, 8625, 8626, 8627 and
-- Railway's AI_BRIDGE_LINES lists the same four, so the one-at-a-time stop is removed. The bridge's
-- free-line count (bridgeFreeLines) now decides how many AI calls run at once.
DROP TRIGGER IF EXISTS ai_queue_one_calling_guard ON public.ai_call_queue;
DROP FUNCTION IF EXISTS public.ai_queue_one_calling_guard();
