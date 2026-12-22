// Borrower profile → History (user, 2026-12-22): every call on this account in one timeline: which
// agent called and what they saved, or the AI and what the AI recorded. An AI call is saved on
// call_logs under its ai_calls id (ai-agent/queue.server.ts), so the two are joined by id; the AI's
// own word and summary come from ai_calls.
import { useEffect, useMemo, useState } from "react";
import { Bot, Headphones, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { aiResultLabel } from "@/components/ai-calls/ai-words";
import { getAiConversations, type AiConversation } from "@/lib/ai-handoff-actions.server";
import { DIAL_MODE_META, OUTCOME_META } from "@/lib/call-queue/types";
import type { DispositionRecord } from "@/lib/disposition-store";
import { getAccessToken } from "@/lib/access-token";
import { formatINR } from "@/lib/mock-debtors";
import { cn } from "@/lib/utils";

interface Entry {
  id: string;
  at: string;
  ai: boolean;
  who: string;
  result: string;
  resultCls?: string;
  reason?: string;
  how?: string;
  seconds?: number | null;
  agreed?: string;
  note?: string;
}

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

const length = (s?: number | null) =>
  s ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s` : "";

function agentAgreed(c: DispositionRecord): string {
  if (c.paidAmount)
    return `Paid ${formatINR(c.paidAmount)}${c.paidDate ? ` on ${c.paidDate}` : ""}`;
  if (c.settlementAmount) return `Settlement ${formatINR(c.settlementAmount)}`;
  if (c.ptpAmount || c.ptpDate)
    return `${c.ptpAmount ? formatINR(c.ptpAmount) : "Promise"}${c.ptpDate ? ` by ${c.ptpDate}` : ""}`;
  if (c.callbackDate)
    return `Call back ${c.callbackDate}${c.callbackTime ? ` ${c.callbackTime}` : ""}`;
  return "";
}

export function DebtorHistory({
  debtorId,
  calls,
}: {
  debtorId: string;
  calls: DispositionRecord[];
}) {
  const hasAi = calls.some((c) => c.callType === "bot");
  const [ai, setAi] = useState<AiConversation[] | null>(hasAi ? null : []);
  useEffect(() => {
    if (!hasAi) return;
    let gone = false;
    void (async () => {
      try {
        const r = await getAiConversations({
          data: { accessToken: await getAccessToken(), debtorId },
        });
        if (!gone) setAi(r);
      } catch {
        // The call log still says what the AI saved; only its own word and summary are missing.
        if (!gone) setAi([]);
      }
    })();
    return () => {
      gone = true;
    };
  }, [debtorId, hasAi]);

  const entries = useMemo<Entry[]>(() => {
    const aiById = new Map((ai ?? []).map((a) => [a.id, a]));
    const seen = new Set<string>();
    const out: Entry[] = calls.map((c) => {
      const meta = OUTCOME_META[c.outcome as keyof typeof OUTCOME_META];
      if (c.callType === "bot") {
        const a = aiById.get(c.id);
        seen.add(c.id);
        return {
          id: c.id,
          at: c.time,
          ai: true,
          who: "AI",
          result: a ? aiResultLabel(a.status, a.outcome) : (meta?.label ?? c.outcome),
          reason: a ? undefined : c.reason,
          seconds: a?.seconds ?? c.durationSeconds,
          agreed: a
            ? [
                a.promiseAmount && `${formatINR(a.promiseAmount)} by ${a.promiseDate}`,
                a.callbackAt && `Call back ${a.callbackAt}`,
                a.givenTo && `Given to ${a.givenTo}`,
              ]
                .filter(Boolean)
                .join(" · ")
            : agentAgreed(c),
          note: a?.summary ?? c.notes,
        };
      }
      return {
        id: c.id,
        at: c.time,
        ai: false,
        who: c.agentName || "Agent",
        result: meta?.label ?? c.outcome,
        resultCls: meta?.cls,
        reason: c.reason,
        how:
          c.dialMode === "no_call"
            ? "Updated without a call"
            : c.dialMode
              ? DIAL_MODE_META[c.dialMode as keyof typeof DIAL_MODE_META]?.label
              : undefined,
        seconds: c.dialMode === "no_call" ? null : c.durationSeconds,
        agreed: agentAgreed(c),
        note: c.notes,
      };
    });
    // An AI call whose result never reached the call log still belongs in the history.
    for (const a of ai ?? [])
      if (!seen.has(a.id))
        out.push({
          id: a.id,
          at: a.at,
          ai: true,
          who: "AI",
          result: aiResultLabel(a.status, a.outcome),
          seconds: a.seconds,
          note: a.summary ?? undefined,
        });
    return out.sort((x, y) => y.at.localeCompare(x.at));
  }, [calls, ai]);

  if (hasAi && !ai) return <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />;
  if (!entries.length)
    return <p className="text-sm text-muted-foreground">Nobody has called this borrower yet.</p>;
  const aiCount = entries.filter((e) => e.ai).length;
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        {entries.length} {entries.length === 1 ? "call" : "calls"}: {entries.length - aiCount} by
        agents, {aiCount} by the AI. Newest first.
      </p>
      <ol className="space-y-2">
        {entries.map((e) => (
          <li
            key={e.id}
            className={cn(
              "rounded-md border p-3 text-sm",
              e.ai ? "border-violet-500/30 bg-violet-500/5" : "border-border",
            )}
          >
            <div className="flex flex-wrap items-center gap-2">
              {e.ai ? (
                <Bot className="h-4 w-4 text-violet-500" aria-hidden />
              ) : (
                <Headphones className="h-4 w-4 text-muted-foreground" aria-hidden />
              )}
              <span className="font-medium">{e.who}</span>
              <Badge variant="outline" className={cn("text-[11px]", e.resultCls)}>
                {e.result}
              </Badge>
              {e.reason && <span className="text-xs text-muted-foreground">{e.reason}</span>}
              <span className="ml-auto text-xs text-muted-foreground">{when(e.at)}</span>
            </div>
            {(e.how || e.seconds || e.agreed) && (
              <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                {e.how && <span>{e.how}</span>}
                {e.seconds ? <span>{length(e.seconds)}</span> : null}
                {e.agreed && <span className="text-foreground">{e.agreed}</span>}
              </div>
            )}
            {e.note && (
              <p className="mt-1.5 whitespace-pre-line rounded bg-muted px-2 py-1 text-xs text-foreground/80">
                {e.note}
              </p>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
