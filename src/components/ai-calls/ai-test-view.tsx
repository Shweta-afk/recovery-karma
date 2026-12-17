// Admin → AI Calls (pilot, 2026-12-17): our own team's phones with made-up loans, the AI ringing
// them one at a time, and each call's words to read and mark. Server: ai-test-actions.server.ts.
import { useCallback, useEffect, useRef, useState } from "react";
import { BotMessageSquare, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { AiCallsPanel, useAiQueue } from "@/components/call-queue/ai-calls";
import { parseTestPeople } from "@/lib/ai-agent/test-people";
import { getAccessToken } from "@/lib/access-token";
import { errorText } from "@/lib/app-error";
import {
  addAiTestPeople,
  getAiTestView,
  removeAiTestPerson,
  reviewAiCall,
  type AiTestCall,
  type AiTestView as View,
} from "@/lib/ai-test-actions.server";

const when = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "numeric",
  month: "short",
  hour: "numeric",
  minute: "2-digit",
});

const RESULT: Record<string, string> = {
  ptp: "Promised to pay",
  promised: "Promised to pay",
  paid: "Says paid",
  settlement: "Settlement",
  callback: "Call back",
  dispute: "Dispute",
  refused: "Refused",
  not_borrower: "Someone else answered",
  wrong_number: "Wrong number",
  ended_early: "Cut off early",
  no_answer: "No answer",
};
const STATUS: Record<string, string> = {
  requested: "Calling",
  placed: "Calling",
  no_answer: "No answer",
  busy: "Busy",
  failed: "Not connected",
  error: "Not placed",
};

function Tile({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <Card className="p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-2xl font-semibold">{value}</p>
      <p className="text-xs text-muted-foreground">{note}</p>
    </Card>
  );
}

export function AiTestView() {
  const [view, setView] = useState<View | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const queue = useAiQueue();

  const load = useCallback(async () => {
    try {
      setView(await getAiTestView({ data: { accessToken: await getAccessToken() } }));
      setFailed(false);
    } catch (e) {
      setFailed(true);
      toast.error(errorText(e, "Could not load AI calls."));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  // A call just started or finished: show it without a page reload.
  const progress = queue.items.map((i) => i.status).join();
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else void load();
  }, [progress, load]);

  if (view === undefined)
    return failed ? (
      <Button variant="outline" onClick={() => void load()}>
        Try again
      </Button>
    ) : (
      <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
    );
  if (view === null)
    return (
      <p className="text-sm text-muted-foreground">
        AI calls are not switched on for your company.
      </p>
    );

  const list = parseTestPeople(text);
  const waiting = new Set(
    queue.items
      .filter((i) => i.status === "waiting" || i.status === "calling")
      .map((i) => i.debtorId),
  );

  const add = async () => {
    setBusy(true);
    try {
      const r = await addAiTestPeople({
        data: { accessToken: await getAccessToken(), people: list.people },
      });
      if (r.added) toast.success(`${r.added} ${r.added === 1 ? "person" : "people"} added.`);
      for (const m of r.refused.slice(0, 5)) toast.error(m);
      if (r.refused.length > 5) toast.error(`${r.refused.length - 5} more were not added.`);
      setText("");
      await load();
    } catch (e) {
      toast.error(errorText(e, "Could not add these people."));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (debtorId: string, name: string) => {
    if (!window.confirm(`Remove ${name}? The AI will not be able to call this phone any more.`))
      return;
    try {
      await removeAiTestPerson({ data: { accessToken: await getAccessToken(), debtorId } });
      await load();
    } catch (e) {
      toast.error(errorText(e, "Could not remove this person."));
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">AI Calls</h1>
        <p className="text-sm text-muted-foreground">
          Test the AI on your own team&apos;s phones, with made-up loans. It can only call the
          people on this list, between 8 am and 8 pm.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile
          label="Phone lines"
          value={view.lines.limit == null ? "—" : `${view.lines.free} free`}
          note={
            view.lines.limit == null ? "No limit set" : `of ${view.lines.limit}, shared with agents`
          }
        />
        <Tile
          label="Calling numbers"
          value={String(view.numbers.total)}
          note={`${view.numbers.manual} Manual Dial, ${view.numbers.queue} Call Queue, ${view.numbers.daily} daily fresh`}
        />
        <Tile
          label="AI calls at once"
          value="1"
          note={`The AI has one extension. It rotates over ${view.numbers.forAi} numbers.`}
        />
        <Tile
          label="AI calls today"
          value={String(view.today.calls)}
          note={`${view.today.answered} answered, ${view.today.minutes} AI minutes`}
        />
      </div>

      <AiCallsPanel items={queue.items} running={queue.running} onStop={() => void queue.stop()} />

      <Card className="space-y-3 p-4">
        <h2 className="font-semibold">Add your team</h2>
        <p className="text-sm text-muted-foreground">
          One person per line: name, mobile number, language. You can paste straight from Excel.
          Without a language the AI starts in Hindi. Tell each person first that the AI will call.
        </p>
        <Textarea
          rows={5}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Name, 10-digit number, Marathi"
          aria-label="People to add"
          disabled={!view.portfolioReady}
        />
        {list.problems.length > 0 && (
          <ul className="text-xs text-destructive">
            {list.problems.slice(0, 8).map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
        <Button
          size="sm"
          onClick={() => void add()}
          disabled={busy || !list.people.length || !view.portfolioReady}
        >
          {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
          Add {list.people.length || ""} {list.people.length === 1 ? "person" : "people"}
        </Button>
        {!view.portfolioReady && (
          <p className="text-xs text-destructive">The test portfolio is closed.</p>
        )}
      </Card>

      <Card className="p-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">People ({view.people.length})</h2>
          <Button
            size="sm"
            disabled={!view.people.length || !queue.available}
            onClick={() => {
              if (
                window.confirm(
                  `The AI will call ${view.people.length} people one after another. Start?`,
                )
              )
                void queue.add(view.people.map((p) => p.debtorId));
            }}
          >
            <BotMessageSquare className="mr-1 h-4 w-4" /> Call everyone
          </Button>
        </div>
        <div className="divide-y divide-border">
          {view.people.map((p) => (
            <div
              key={p.debtorId}
              className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 text-sm"
            >
              <div className="min-w-40 flex-1">
                <p className="font-medium">{p.name}</p>
                <p className="text-xs text-muted-foreground">
                  {p.phone} · {p.language}
                  {p.amountDue && ` · ₹${Number(p.amountDue).toLocaleString("en-IN")} due`}
                </p>
              </div>
              <p className="min-w-40 flex-1 text-xs text-muted-foreground">{p.idea}</p>
              <Button
                size="sm"
                variant="outline"
                disabled={waiting.has(p.debtorId) || !queue.available}
                onClick={() => void queue.add([p.debtorId])}
              >
                {waiting.has(p.debtorId) ? "In the list" : "AI call"}
              </Button>
              <Button
                size="icon"
                variant="ghost"
                aria-label={`Remove ${p.name}`}
                onClick={() => void remove(p.debtorId, p.name)}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
          {!view.people.length && (
            <p className="py-3 text-sm text-muted-foreground">Nobody yet. Add your team above.</p>
          )}
        </div>
      </Card>

      <Card className="p-4">
        <h2 className="mb-2 font-semibold">Last 50 calls</h2>
        <div className="divide-y divide-border">
          {view.calls.map((c) => (
            <CallRow key={c.id} call={c} onSaved={load} />
          ))}
          {!view.calls.length && (
            <p className="py-3 text-sm text-muted-foreground">No AI calls yet.</p>
          )}
        </div>
      </Card>
    </div>
  );
}

function CallRow({ call, onSaved }: { call: AiTestCall; onSaved: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState(call.note ?? "");
  const [busy, setBusy] = useState(false);
  const save = async (review: "good" | "fix") => {
    if (review === "fix" && !note.trim()) {
      toast.error("Write what the AI should have said or done.");
      return;
    }
    setBusy(true);
    try {
      await reviewAiCall({
        data: { accessToken: await getAccessToken(), callId: call.id, review, note },
      });
      toast.success("Saved.");
      await onSaved();
    } catch (e) {
      toast.error(errorText(e, "Could not save this."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="py-2 text-sm">
      <button
        type="button"
        className="flex w-full flex-wrap items-center gap-2 text-left"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className="font-medium">{call.name}</span>
        <Badge variant="outline">
          {call.status === "connected"
            ? (RESULT[call.outcome ?? ""] ?? "Answered")
            : (STATUS[call.status] ?? call.status)}
        </Badge>
        {call.review && (
          <Badge variant={call.review === "good" ? "secondary" : "destructive"}>
            {call.review === "good" ? "Good" : "Needs fixing"}
          </Badge>
        )}
        <span className="ml-auto text-xs text-muted-foreground">
          {when.format(new Date(call.at))}
          {call.status === "connected" && call.seconds != null && ` · ${call.seconds} s`}
        </span>
      </button>
      {call.summary && <p className="mt-0.5 text-xs text-muted-foreground">{call.summary}</p>}
      {open && (
        <div className="mt-2 space-y-3 rounded-lg bg-muted/40 p-3">
          {call.transcript.map((t, i) => (
            <div key={i}>
              <span className="text-xs font-semibold">{t.who === "ai" ? "AI" : "Person"}</span>
              <p>{t.text}</p>
              {t.english && <p className="text-xs text-muted-foreground">{t.english}</p>}
            </div>
          ))}
          {!call.transcript.length && (
            <p className="text-xs text-muted-foreground">Nothing was said on this call.</p>
          )}
          {call.status === "connected" && (
            <div className="space-y-2 border-t border-border pt-3">
              <Textarea
                rows={2}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={1000}
                placeholder="What should the AI have said or done?"
                aria-label="Note on this call"
              />
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void save("good")}
                >
                  Good call
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void save("fix")}
                >
                  Needs fixing
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
