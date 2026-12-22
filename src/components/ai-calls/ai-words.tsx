// What was said on an AI call, and the plain words for how it went. Used wherever AI calls show.
import type { AiTranscriptLine } from "@/lib/ai-agent/transcript";

const RESULT: Record<string, string> = {
  ptp: "Promised to pay",
  promised: "Promised to pay",
  ptp_unclear: "Promise not clear",
  paid: "Says paid",
  settlement: "Accepted a settlement",
  settlement_unclear: "Asked for a settlement",
  callback: "Call back",
  transferred: "Wants a person",
  dispute: "Dispute",
  refused: "Refused",
  not_borrower: "Someone else answered",
  wrong_number: "Wrong number",
  deceased: "Reported deceased",
  medical: "Too ill to talk",
  ended_early: "Cut off early",
  voicemail: "Voicemail",
  call_screening: "Call screening",
  wrong_number_unclear: "Says paid, then wrong number",
  no_conversation: "No reply",
  requested: "Calling",
  placed: "Calling",
  connected: "Answered",
  no_answer: "No answer",
  busy: "Busy",
  failed: "Not connected",
  error: "Not placed",
};

export const aiResultLabel = (status: string, outcome: string | null) =>
  RESULT[status === "connected" ? (outcome ?? status) : status] ?? "Answered";

export const aiCallTime = (iso: string) => WHEN.format(new Date(iso));
const WHEN = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "numeric",
  month: "short",
  hour: "numeric",
  minute: "2-digit",
});

export function AiWords({ lines }: { lines: AiTranscriptLine[] }) {
  if (!lines.length)
    return <p className="text-xs text-muted-foreground">Nothing was said on this call.</p>;
  return (
    <div className="space-y-3">
      {lines.map((t, i) => (
        <div key={i}>
          <span className="text-xs font-semibold">{t.who === "ai" ? "AI" : "Borrower"}</span>
          <p>{t.text}</p>
          {t.english && <p className="text-xs text-muted-foreground">{t.english}</p>}
        </div>
      ))}
    </div>
  );
}
