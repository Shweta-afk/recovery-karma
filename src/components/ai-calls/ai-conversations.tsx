// A borrower's AI calls on their profile: the summary, what was agreed, and every word (2026-12-18).
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RecordingAudio } from "@/components/telephony/recording-audio";
import { AiWords, aiCallTime, aiResultLabel } from "@/components/ai-calls/ai-words";
import { getAiConversations, type AiConversation } from "@/lib/ai-handoff-actions.server";
import { getAccessToken } from "@/lib/access-token";
import { errorText } from "@/lib/app-error";
import { formatINR } from "@/lib/mock-debtors";

export function AiConversations({ debtorId }: { debtorId: string }) {
  const [rows, setRows] = useState<AiConversation[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    setRows(null);
    setFailed(null);
    void (async () => {
      try {
        const r = await getAiConversations({
          data: { accessToken: await getAccessToken(), debtorId },
        });
        if (!gone) setRows(r);
      } catch (e) {
        if (!gone) setFailed(errorText(e, "Could not load the AI conversations."));
      }
    })();
    return () => {
      gone = true;
    };
  }, [debtorId]);

  if (failed) return <p className="text-sm text-destructive">{failed}</p>;
  if (!rows) return <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />;
  if (!rows.length)
    return <p className="text-sm text-muted-foreground">The AI has not called this borrower.</p>;
  return (
    <div className="space-y-3">
      {rows.map((c, i) => (
        <Conversation key={c.id} call={c} openAtFirst={i === 0} />
      ))}
    </div>
  );
}

function Conversation({ call, openAtFirst }: { call: AiConversation; openAtFirst: boolean }) {
  const [open, setOpen] = useState(openAtFirst);
  const agreed = [
    call.promiseAmount && `${formatINR(call.promiseAmount)} by ${call.promiseDate}`,
    call.callbackAt && `Call back ${call.callbackAt}`,
    call.givenTo && `Given to ${call.givenTo}`,
  ].filter(Boolean);
  return (
    <div className="rounded-md border border-border p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">{aiResultLabel(call.status, call.outcome)}</Badge>
        <span className="text-xs text-muted-foreground">
          {aiCallTime(call.at)}
          {call.status === "connected" && call.seconds != null && ` · ${call.seconds} s`}
          {` · ${call.language}`}
        </span>
      </div>
      {call.summary && <p className="mt-2">{call.summary}</p>}
      {agreed.length > 0 && (
        <p className="mt-1 text-xs text-muted-foreground">{agreed.join(" · ")}</p>
      )}
      {call.recording && (
        <div>
          <RecordingAudio url={call.recording} compact />
        </div>
      )}
      {call.transcript.length > 0 && (
        <Button
          variant="link"
          size="sm"
          className="h-7 px-0 text-xs"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "Hide the conversation" : "Read the conversation"}
        </Button>
      )}
      {open && call.transcript.length > 0 && (
        <div className="rounded-md bg-muted/40 p-3">
          <AiWords lines={call.transcript} />
        </div>
      )}
    </div>
  );
}
