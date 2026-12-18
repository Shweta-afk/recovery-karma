// Pure, and safe to import in the browser (sarvam-rules.ts is not: it uses node:crypto).

/** The languages the AI speaks, by the name the voice service uses for them (user, 2026-12-18: only
 *  these six). The CHECK on `ai_calls.language` allows five more, from earlier calls. */
export const AI_LANGUAGES = {
  hi: "Hindi",
  en: "English",
  mr: "Marathi",
  gu: "Gujarati",
  kn: "Kannada",
  ta: "Tamil",
} as const;
export type AiLanguage = keyof typeof AI_LANGUAGES;
export const AI_LANGUAGE_CODES = Object.keys(AI_LANGUAGES) as [AiLanguage, ...AiLanguage[]];

const EARLIER: Record<string, string> = {
  bn: "Bengali",
  ml: "Malayalam",
  or: "Odia",
  pa: "Punjabi",
  te: "Telugu",
};
/** The name to show for a past call's language. */
export const languageName = (code: string): string =>
  AI_LANGUAGES[code as AiLanguage] ?? EARLIER[code] ?? "";
