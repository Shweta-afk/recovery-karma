import { useState } from "react";
import { Loader2, Send } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { QUESTION_STATUS_LABEL } from "@/lib/company-controls";
import type { CompanyQuestion } from "@/lib/company-controls.server";

const BADGE: Record<CompanyQuestion["status"], "default" | "secondary" | "outline"> = {
  open: "default",
  answered: "secondary",
  closed: "outline",
};

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });

/** One question with its messages and a reply box — the same on the superadmin's Controls tab
 *  and the company admin's Questions page. `side` decides whose messages sit on the right. */
export function QuestionThread({
  q,
  side,
  onReply,
  actions,
}: {
  q: CompanyQuestion;
  side: "samvadx" | "company";
  onReply?: (body: string) => Promise<void>;
  actions?: React.ReactNode;
}) {
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const canReply = onReply && !(side === "company" && q.status === "closed");

  const send = async () => {
    if (!onReply || !draft.trim()) return;
    setBusy(true);
    try {
      await onReply(draft.trim());
      setDraft("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-lg border border-border p-3 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-semibold break-words">{q.subject}</p>
          <p className="text-[11px] text-muted-foreground">
            Asked {when(q.createdAt)}
            {q.createdBy ? ` by ${q.createdBy}` : ""}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant={BADGE[q.status]}>{QUESTION_STATUS_LABEL[q.status]}</Badge>
          {actions}
        </div>
      </div>
      <div className="space-y-2">
        {q.messages.map((m) => {
          const mine = m.authorKind === side;
          return (
            <div key={m.id} className={mine ? "flex justify-end" : "flex justify-start"}>
              <div
                className={
                  "max-w-[85%] rounded-lg px-3 py-2 text-sm whitespace-pre-wrap break-words " +
                  (mine ? "bg-primary/10" : "bg-muted")
                }
              >
                <p className="text-[11px] font-medium text-muted-foreground mb-0.5">
                  {m.authorKind === "samvadx" ? "SamvadX" : "Company"}
                  {m.authorName ? ` · ${m.authorName}` : ""} · {when(m.createdAt)}
                </p>
                {m.body}
              </div>
            </div>
          );
        })}
      </div>
      {canReply && (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <Textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Write a reply…"
            className="min-h-[64px] text-sm"
            maxLength={5000}
          />
          <Button size="sm" className="gap-1.5" disabled={busy || !draft.trim()} onClick={send}>
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Send className="h-3.5 w-3.5" />
            )}
            Reply
          </Button>
        </div>
      )}
      {side === "company" && q.status === "closed" && (
        <p className="text-[11px] text-muted-foreground">SamvadX closed this question.</p>
      )}
    </div>
  );
}
