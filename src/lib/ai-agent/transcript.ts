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

/** What the person who picked up said, in both languages, one string per turn. */
const personSaid = (raw: unknown): string[] =>
  transcriptLines(raw)
    .filter((l) => l.who === "person")
    .map((l) => `${l.english ?? ""} ${l.text}`);

const VOICEMAIL =
  /record (your|a) message|finished recording|at the tone|(after|at) the beep|leave (a|your) message|voice ?mail|\bmailbox\b|बीप के बाद|(संदेश|मैसेज) (रिकॉर्ड|छोड़)/i;

/** A voicemail or a recorded announcement picked up, not a person. */
export function isVoicemail(raw: unknown): boolean {
  return VOICEMAIL.test(personSaid(raw).find((t) => !SCREENING.test(t)) ?? "");
}

/** What a phone's automatic call screening says before it rings the person: the iPhone's and
 *  Google's words, and any assistant that asks for a name and a reason. */
const SCREENING =
  /record your name|(say|state) your name and (why|the reason)|reason for (calling|your call)|(call )?screening (service|assistant)|see if (this|the) person is available|\b(this|the) person( you('re| are) (calling|trying to reach))? (is(n't| not| currently| unavailable)|can('t|not))|thank(s| you)[.,!]? please stay on the line/i;

/** The phone's call screening answered and no person ever came on the line. */
export function onlyCallScreening(raw: unknown): boolean {
  const said = personSaid(raw);
  return said.length > 0 && said.every((t) => SCREENING.test(t));
}

/** They said it is paid or settled already. Only asking for a settlement doesn't count. */
export function saidAlreadyPaid(raw: unknown): boolean {
  return personSaid(raw).some((t) =>
    /already (been )?(paid|settled|closed|cleared)|\b(i|we|have|has|had|been) paid\b|\b(is|was|been|got) settled|settlement (has|was|already|got|happened|done|made|completed)|पेमेंट (हो गय|कर दि)|सेटलमेंट हो (गय|चुक)/i.test(
      t,
    ),
  );
}

/** The borrower themself brought up a settlement (the AI's own explanation doesn't count). */
export function askedForSettlement(raw: unknown): boolean {
  return transcriptLines(raw).some(
    (l) => l.who === "person" && /\bsettl|सेटल/i.test(`${l.english ?? ""} ${l.text}`),
  );
}
