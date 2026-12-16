// Pure, and safe to import in the browser (sarvam-rules.ts is not: it uses node:crypto).

/** Every language the voice service speaks, by the name it uses for them. Keep in step with the
 *  CHECK on `ai_calls.language`. */
export const AI_LANGUAGES = {
  hi: "Hindi",
  en: "English",
  mr: "Marathi",
  bn: "Bengali",
  gu: "Gujarati",
  kn: "Kannada",
  ml: "Malayalam",
  or: "Odia",
  pa: "Punjabi",
  ta: "Tamil",
  te: "Telugu",
} as const;
export type AiLanguage = keyof typeof AI_LANGUAGES;
export const AI_LANGUAGE_CODES = Object.keys(AI_LANGUAGES) as [AiLanguage, ...AiLanguage[]];
