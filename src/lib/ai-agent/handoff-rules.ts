// Pure rules for giving an account to a person after an AI call (2026-12-18): when, and to whom.
// I/O is in handoffs.server.ts. Tested in scripts/ai-handoffs.test.ts.
import { askedForSettlement } from "./transcript";
import type { AiOutcome, SarvamCallStatus } from "./sarvam-rules";

export type HandoffReason = "settlement" | "callback" | "dispute" | "paid" | "death" | "medical";

/** Why a person should take this borrower, or null when the AI's call needs nobody. */
export function handoffReason(
  status: SarvamCallStatus,
  o: AiOutcome,
  transcript: unknown,
): HandoffReason | null {
  if (status !== "connected") return null;
  // The AI told them a document is needed and an executive will follow up (user, 2026-12-23).
  if (o.outcome === "deceased") return "death";
  if (o.aiOutcome === "medical") return "medical";
  if (o.aiOutcome === "wrong_number" || o.aiOutcome === "not_borrower") return null;
  // Before settlement: "it is settled" also names one.
  if (o.outcome === "paid") return "paid";
  if (
    o.outcome === "settlement" ||
    o.aiOutcome === "settlement_unclear" ||
    askedForSettlement(transcript)
  )
    return "settlement";
  if (o.outcome === "dispute") return "dispute";
  if (o.callbackAt || o.aiOutcome === "transferred") return "callback";
  return null;
}

export interface Candidate {
  id: string;
  name: string;
  /** The account is already assigned to them. */
  owns: boolean;
  /** They have spoken to this borrower before. */
  spokeBefore: boolean;
  /** Accounts the AI gave them in the last 30 days that they have not called yet. */
  waiting: number;
  /** Conversations in the last 30 days, and those that ended in a promise, settlement or payment. */
  contacts: number;
  wins: number;
}

/** Fewer conversations than this say nothing about how good someone is at it. */
const MIN_CONTACTS = 20;
const rate = (c: Candidate) => (c.contacts >= MIN_CONTACTS ? c.wins / c.contacts : 0);

/** The agent to give the account to, and the reason in plain words. Whoever already knows the
 *  borrower first, then whoever has least waiting, then whoever closes most. */
export function suggestAgent(candidates: Candidate[]): { id: string; why: string } | null {
  const best = [...candidates].sort(
    (a, b) =>
      Number(b.owns) - Number(a.owns) ||
      Number(b.spokeBefore) - Number(a.spokeBefore) ||
      a.waiting - b.waiting ||
      rate(b) - rate(a) ||
      a.name.localeCompare(b.name),
  )[0];
  if (!best) return null;
  if (best.owns) return { id: best.id, why: "Already has this account." };
  if (best.spokeBefore) return { id: best.id, why: "Has spoken to this borrower before." };
  const load = best.waiting
    ? `${best.waiting} from the AI still to call, the fewest in the team`
    : "Nothing from the AI waiting";
  return {
    id: best.id,
    why: rate(best)
      ? `${load}. ${Math.round(rate(best) * 100)}% of their conversations end in a promise, settlement or payment.`
      : `${load}.`,
  };
}

export const HANDOFF_TEXT: Record<HandoffReason, string> = {
  settlement: "Asked for a settlement",
  callback: "Wants a person to call",
  dispute: "Disputes the loan",
  paid: "Says it is already paid",
  death: "Reported to have died: death certificate to come by email",
  medical: "Too ill to talk: medical document to come by email",
};
