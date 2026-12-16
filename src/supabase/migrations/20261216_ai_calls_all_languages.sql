-- AI calls in every language the voice service speaks (user, 2026-12-16). Only widens the CHECK.
-- Keep in step with AI_LANGUAGES in src/lib/ai-agent/languages.ts.
ALTER TABLE public.ai_calls DROP CONSTRAINT IF EXISTS ai_calls_language_check;
ALTER TABLE public.ai_calls ADD CONSTRAINT ai_calls_language_check
  CHECK (language IN ('hi', 'en', 'mr', 'bn', 'gu', 'kn', 'ml', 'or', 'pa', 'ta', 'te'));
