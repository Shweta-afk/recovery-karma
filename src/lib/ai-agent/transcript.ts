// An AI call's words, as the screens show them. Pure and browser-safe.

export interface AiTranscriptLine {
  who: "ai" | "person";
  text: string;
  /** Only when the call was in another language. */
  english: string | null;
}

export function transcriptLines(raw: unknown): AiTranscriptLine[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 400).flatMap((t) => {
    const r = (t ?? {}) as Record<string, unknown>;
    const text = String(r.indic_text ?? r.en_text ?? "").trim();
    const english = String(r.en_text ?? "").trim();
    if (!text) return [];
    return [
      {
        who: r.role === "user" ? ("person" as const) : ("ai" as const),
        text,
        english: english && english !== text ? english : null,
      },
    ];
  });
}

/** The borrower themself brought up a settlement (the AI's own explanation doesn't count). */
export function askedForSettlement(raw: unknown): boolean {
  return transcriptLines(raw).some(
    (l) => l.who === "person" && /\bsettl|सेटल/i.test(`${l.english ?? ""} ${l.text}`),
  );
}
