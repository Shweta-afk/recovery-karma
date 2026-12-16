// Sorts recorded calls for training our own AI (user, 2026-12-07: "some calls on our end may not be
// best data"). Pure: no I/O. Used by scripts/training-data/build-dataset.ts, tested in
// scripts/training-data-screening.test.ts.
//
// Buckets:
//   never_use          bad audio, a banned phrase by the agent (or by an unknown speaker), or a fatal audit
//   good_example       clean, and a good auditor score / exemplary, or (no audit) a productive outcome
//   borrower_questions clean audio of a real conversation — the borrower's side is what we learn from
//   hearing_only       clean audio, too little conversation to learn behaviour from
//   pending            not transcribed yet (metadata-only screening)

export type Bucket =
  "never_use" | "good_example" | "borrower_questions" | "hearing_only" | "pending";

export type Speaker = "agent" | "borrower" | null;

export interface Segment {
  start: number; // seconds
  end: number;
  text: string;
  speaker?: Speaker;
}

export interface AuditInfo {
  finalPercent: number | null;
  fatal: boolean;
  exemplary: boolean;
}

export interface CallFacts {
  durationSeconds: number;
  outcome: string | null;
  audit: AuditInfo | null;
}

export type BannedCategory =
  "police_or_arrest" | "legal_threat" | "visit_threat" | "third_party" | "abuse" | "intimidation";

// Roman Hinglish, Devanagari (Hindi + Marathi) and English. Matched on word starts, case-insensitive.
// Deliberately broad: a false alarm only costs us one training call; a miss teaches the AI to threaten.
const BANNED: Record<BannedCategory, string[]> = {
  police_or_arrest: [
    "police",
    "polis",
    "पुलिस",
    "पोलीस",
    "पोलिस",
    "arrest",
    "गिरफ्तार",
    "giraftar",
    "jail",
    "जेल",
    "तुरुंग",
    "turung",
    "एफआईआर",
    "warrant",
    "वारंट",
    "thana",
    "थाना",
    "थाने",
  ],
  legal_threat: [
    "court",
    "कोर्ट",
    "अदालत",
    "adalat",
    "legal action",
    "case kar",
    "case darj",
    "केस कर",
    "केस दर्ज",
    "vakil",
    "वकील",
    "criminal",
    "क्रिमिनल",
    "section 138",
  ],
  visit_threat: [
    "ghar aa",
    "ghar pe aa",
    "ghar par aa",
    "घर आ",
    "घर पे आ",
    "घर पर आ",
    "ghari yeu",
    "घरी येऊ",
    "office aa",
    "office pe aa",
    "ऑफिस आ",
    "team bhej",
    "टीम भेज",
    "field visit",
    "recovery agent bhej",
  ],
  third_party: [
    "rishtedar",
    "रिश्तेदार",
    "relatives ko",
    "padosi",
    "पड़ोसी",
    "पडोसी",
    "neighbour",
    "neighbor",
    "family ko bata",
    "ghar walo ko",
    "घरवालों को",
    "boss ko",
    "बॉस को",
    "office mein bata",
    "references ko",
    "reference ko call",
    "नातेवाईक",
    "natevaik",
    "शेजारी",
  ],
  abuse: [
    "chutiya",
    "चूतिया",
    "madarchod",
    "मादरचोद",
    "bhenchod",
    "behenchod",
    "बहनचोद",
    "harami",
    "हरामी",
    "kamina",
    "कमीना",
    "saala",
    "साला",
    "gandu",
    "गांडू",
    "bhikari",
    "भिखारी",
    "बेशरम",
    "besharam",
  ],
  intimidation: [
    "dekh lenge",
    "देख लेंगे",
    "dhamki",
    "धमकी",
    "sabak",
    "सबक",
    "izzat",
    "इज्जत",
    "badnaam",
    "बदनाम",
    "naak kat",
    "नाक कट",
    "pata hai main kaun",
    "uthwa",
    "उठवा",
  ],
};

export interface BannedHit {
  category: BannedCategory;
  phrase: string;
  speaker: Speaker;
  at: number;
}

function normalise(s: string): string {
  return ` ${s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s]/gu, " ")
    .replace(/\s+/g, " ")} `;
}

export function bannedHits(segments: Segment[]): BannedHit[] {
  const hits: BannedHit[] = [];
  for (const seg of segments) {
    const text = normalise(seg.text);
    for (const [category, phrases] of Object.entries(BANNED) as [BannedCategory, string[]][]) {
      for (const phrase of phrases) {
        // Word start: preceded by a space (normalise pads the text with spaces).
        if (text.includes(` ${phrase.toLowerCase()}`)) {
          hits.push({ category, phrase, speaker: seg.speaker ?? null, at: seg.start });
        }
      }
    }
  }
  return hits;
}

/** A hit counts against the call unless we know the BORROWER said it (borrowers do mention police). */
export function agentViolations(hits: BannedHit[]): BannedHit[] {
  return hits.filter((h) => h.speaker !== "borrower");
}

export type Topic =
  | "salary_delay"
  | "already_paid"
  | "job_loss"
  | "medical"
  | "death_in_family"
  | "dispute"
  | "wrong_number"
  | "loan_closed"
  | "will_pay_later"
  | "settlement_ask"
  | "payment_link";

const TOPICS: Record<Topic, string[]> = {
  salary_delay: [
    "salary nahi",
    "salary nhi",
    "salary late",
    "सैलरी नहीं",
    "पगार",
    "pagar nahi",
    "तनख्वाह",
  ],
  already_paid: [
    "pay kar diya",
    "paid kar",
    "bhar diya",
    "भर दिया",
    "जमा कर दिया",
    "jama kar diya",
    "already paid",
    "भरले",
  ],
  job_loss: [
    "job chali",
    "job gayi",
    "naukri chali",
    "नौकरी चली",
    "नौकरी नहीं",
    "job nahi",
    "lost my job",
    "नोकरी गेली",
  ],
  medical: ["hospital", "अस्पताल", "बीमार", "bimar", "operation", "ऑपरेशन", "दवाई", "दवाखाना"],
  death_in_family: ["expire ho", "guzar gaye", "गुजर गए", "निधन", "death", "मृत्यु", "वारले"],
  dispute: [
    "maine loan nahi",
    "मैंने लोन नहीं",
    "fraud",
    "फ्रॉड",
    "galat amount",
    "गलत अमाउंट",
    "never took",
  ],
  wrong_number: [
    "wrong number",
    "रॉन्ग नंबर",
    "galat number",
    "गलत नंबर",
    "koi nahi rehta",
    "नहीं जानता",
  ],
  loan_closed: [
    "loan close",
    "लोन बंद",
    "loan band",
    "closed ho gaya",
    "noc",
    "एनओसी",
    "foreclose",
  ],
  will_pay_later: [
    "kal kar",
    "कल कर",
    "next week",
    "agle hafte",
    "अगले हफ्ते",
    "tarikh ko",
    "तारीख को",
    "udya",
  ],
  settlement_ask: [
    "settlement",
    "सेटलमेंट",
    "discount",
    "डिस्काउंट",
    "kam kar do",
    "कम कर दो",
    "waive",
    "माफ",
  ],
  payment_link: [
    "link bhej",
    "लिंक भेज",
    "upi",
    "यूपीआई",
    "qr",
    "account number",
    "gpay",
    "phonepe",
  ],
};

export function topicsOf(segments: Segment[]): Topic[] {
  const text = normalise(segments.map((s) => s.text).join(" "));
  return (Object.entries(TOPICS) as [Topic, string[]][])
    .filter(([, phrases]) => phrases.some((p) => text.includes(` ${p.toLowerCase()}`)))
    .map(([t]) => t);
}

export interface AudioQuality {
  ok: boolean;
  reasons: string[];
  words: number;
  speechRatio: number;
}

/** Judged from the transcript: how much of the call has words, and whether the transcriber
 *  "hallucinated" (the same line again and again — what Whisper does on silence or noise). */
export function audioQuality(segments: Segment[], durationSeconds: number): AudioQuality {
  const reasons: string[] = [];
  const words = segments.reduce((n, s) => n + s.text.trim().split(/\s+/).filter(Boolean).length, 0);
  const speech = segments.reduce((n, s) => n + Math.max(0, s.end - s.start), 0);
  const speechRatio = durationSeconds > 0 ? Math.min(1, speech / durationSeconds) : 0;
  if (words < 15) reasons.push("too_few_words");
  if (durationSeconds >= 20 && speechRatio < 0.25) reasons.push("mostly_silence");
  const counts = new Map<string, number>();
  for (const s of segments) {
    const k = normalise(s.text).trim();
    if (k.length >= 4) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  if ([...counts.values()].some((c) => c >= 4)) reasons.push("repeated_lines");
  return { ok: reasons.length === 0, reasons, words, speechRatio };
}

const PRODUCTIVE = new Set(["promised", "paid", "partial_paid", "settlement", "callback"]);
const NO_CONTACT = new Set(["no_answer", "voicemail"]);

export const GOOD_AUDIT_PERCENT = 85;
export const WEAK_AUDIT_PERCENT = 70;
export const MIN_CONVERSATION_SECONDS = 45;

export interface Screening {
  bucket: Bucket;
  reasons: string[];
  hits: BannedHit[];
  topics: Topic[];
  quality: AudioQuality | null;
}

export function screenCall(facts: CallFacts, segments: Segment[] | null): Screening {
  const reasons: string[] = [];
  if (facts.audit?.fatal) {
    return { bucket: "never_use", reasons: ["fatal_audit"], hits: [], topics: [], quality: null };
  }
  if (!segments)
    return { bucket: "pending", reasons: ["not_transcribed"], hits: [], topics: [], quality: null };

  const quality = audioQuality(segments, facts.durationSeconds);
  const hits = agentViolations(bannedHits(segments));
  const topics = topicsOf(segments);
  if (!quality.ok) reasons.push(...quality.reasons.map((r) => `audio:${r}`));
  if (hits.length) reasons.push(...[...new Set(hits.map((h) => `banned:${h.category}`))]);
  if (!quality.ok || hits.length) return { bucket: "never_use", reasons, hits, topics, quality };

  const conversation =
    facts.durationSeconds >= MIN_CONVERSATION_SECONDS &&
    !NO_CONTACT.has(facts.outcome ?? "") &&
    quality.words >= 40;
  const audit = facts.audit;
  const goodAudit = !!audit && (audit.exemplary || (audit.finalPercent ?? 0) >= GOOD_AUDIT_PERCENT);
  const weakAudit = !!audit && !audit.exemplary && (audit.finalPercent ?? 0) < WEAK_AUDIT_PERCENT;

  if (conversation && (goodAudit || (!audit && PRODUCTIVE.has(facts.outcome ?? "")))) {
    reasons.push(goodAudit ? "good_audit" : "productive_outcome");
    return { bucket: "good_example", reasons, hits, topics, quality };
  }
  if (conversation) {
    if (weakAudit) reasons.push("weak_audit");
    return { bucket: "borrower_questions", reasons, hits, topics, quality };
  }
  reasons.push("too_short_for_behaviour");
  return { bucket: "hearing_only", reasons, hits, topics, quality };
}

/** Before transcribing: what the call's metadata alone already decides (for the dry run). */
export function preScreen(facts: CallFacts): "never_use" | "candidate_good" | "candidate" {
  if (facts.audit?.fatal) return "never_use";
  const goodAudit =
    !!facts.audit &&
    (facts.audit.exemplary || (facts.audit.finalPercent ?? 0) >= GOOD_AUDIT_PERCENT);
  if (
    facts.durationSeconds >= MIN_CONVERSATION_SECONDS &&
    (goodAudit || (!facts.audit && PRODUCTIVE.has(facts.outcome ?? "")))
  )
    return "candidate_good";
  return "candidate";
}

// Two-channel recordings: which channel is the agent. The agent opens with who they are and why.
const AGENT_MARKERS = [
  "bol raha",
  "bol rahi",
  "बोल रहा",
  "बोल रही",
  "calling from",
  "se bol",
  "से बोल",
  "aapka loan",
  "आपका लोन",
  "emi",
  "ईएमआई",
  "due hai",
  "ड्यू",
  "payment kab",
  "पेमेंट कब",
  "bank se",
  "बैंक से",
];

export function guessAgentChannel(channels: Segment[][]): number | null {
  if (channels.length !== 2) return null;
  const score = channels.map((segs) => {
    const t = normalise(segs.map((s) => s.text).join(" "));
    return AGENT_MARKERS.reduce((n, m) => n + (t.includes(` ${m.toLowerCase()}`) ? 1 : 0), 0);
  });
  if (score[0] === score[1]) return null;
  return score[0] > score[1] ? 0 : 1;
}

/** Hide personal details before anything is saved: phone and account numbers, emails, UPI IDs,
 *  PAN, and the borrower's own name. Small amounts ("5000") are kept — they are part of the talk. */
export function redact(text: string, names: string[] = []): string {
  let out = text
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[EMAIL]")
    .replace(/\b[\w.-]{2,}@[a-z]{2,}\b/gi, "[UPI]")
    .replace(/\b[A-Z]{5}\d{4}[A-Z]\b/gi, "[PAN]")
    .replace(/(?:\+?91[\s-]?)?(?:\d[\s-]?){10}\b/g, "[NUMBER]")
    .replace(/\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{8,}\b/gi, "[ID]")
    .replace(/\b\d{7,}\b/g, "[NUMBER]");
  const parts = [
    ...new Set(
      names
        .flatMap((n) => n.split(/\s+/))
        .map((p) => p.trim())
        .filter((p) => p.length >= 3),
    ),
  ];
  for (const p of parts) {
    out = out.replace(new RegExp(`(?<![\\p{L}])${escapeRe(p)}(?![\\p{L}])`, "giu"), "[NAME]");
  }
  return out;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
