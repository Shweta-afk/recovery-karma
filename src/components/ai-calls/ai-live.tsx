// The AI at work, on every manager page (user, 2026-12-18): a bar that shows who it is calling and turns
// green when the borrower picks up, an alert at that moment, and a window to listen to the call and read
// it while it goes on. The manager's own phone is not used, so they can keep working their own queue.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useNavigate } from "@tanstack/react-router";
import { BotMessageSquare, FileText, Headphones, Square, X } from "lucide-react";
import { toast } from "sonner";
import { aiResultLabel } from "@/components/ai-calls/ai-words";
import { DebtorProfile } from "@/components/debtor-profile";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { getAccessToken } from "@/lib/access-token";
import { watchAiCall, type AiLiveCall, type AiQueueItem } from "@/lib/ai-queue-actions.server";
import { useAiQueueState, type AiQueue } from "@/lib/ai-queue-state";
import { countAiDay } from "@/lib/ai-agent/live-rules";
import { fetchDebtorRows, type ListedDebtor } from "@/lib/debtor-page-store";
import { LiveSound } from "@/lib/live-sound";
import { formatINR } from "@/lib/mock-debtors";
import { cn } from "@/lib/utils";

interface AiWork {
  queue: AiQueue;
  /** Opens the live window; `listen` starts the sound (call it from a click). */
  openLive: (listen: boolean) => void;
  /** Opens a borrower's profile on their AI calls. */
  openBorrower: (debtorId: string) => void;
}

const Ctx = createContext<AiWork | null>(null);

export function useAiWork(): AiWork {
  const c = useContext(Ctx);
  if (!c) throw new Error("useAiWork must be used within AiQueueProvider");
  return c;
}

export const clock = (s: number) =>
  `${Math.floor(s / 60)}:${String(Math.max(0, Math.floor(s % 60))).padStart(2, "0")}`;

/** Ticks once a second while `on`, so a running time on screen moves. */
export function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

function resultLine(i: AiQueueItem): string {
  const money = i.promiseAmount
    ? `: ${formatINR(i.promiseAmount)}${i.promiseDate ? ` by ${i.promiseDate}` : ""}`
    : i.callbackAt
      ? `: ${i.callbackAt}`
      : "";
  return `${aiResultLabel("connected", i.outcome)}${money}`;
}

export function AiQueueProvider({ children }: { children: ReactNode }) {
  const [profile, setProfile] = useState<ListedDebtor | null>(null);
  const [sound, setSound] = useState<LiveSound | null>(null);
  const [windowOpen, setWindowOpen] = useState(false);
  const told = useRef("");

  const openBorrower = useCallback((debtorId: string) => {
    void fetchDebtorRows({ ids: [debtorId], queue: true }, 0, 1)
      .then((rows) =>
        rows[0] ? setProfile(rows[0]) : toast.error("This borrower can't be opened."),
      )
      .catch(() => toast.error("Could not open this borrower."));
  }, []);

  const queue = useAiQueueState((i) =>
    toast.success(`AI call with ${i.name} finished`, {
      description: resultLine(i),
      duration: 10_000,
      action: { label: "Open", onClick: () => openBorrower(i.debtorId) },
    }),
  );

  const stopSound = () => {
    sound?.close();
    setSound(null);
  };
  const openLive = useCallback(
    (listen: boolean) => {
      setWindowOpen(true);
      if (told.current) toast.dismiss(`ai-${told.current}`);
      if (listen && !sound) setSound(new LiveSound());
    },
    [sound],
  );

  // Told once per call, the moment the borrower picks up.
  const call = queue.live;
  const talking = call?.phase === "talking";
  useEffect(() => {
    if (!call || !talking || told.current === call.callId) return;
    told.current = call.callId;
    toast.success(`${call.name} picked up the AI's call`, {
      id: `ai-${call.callId}`,
      description: "Listen in, or read the conversation as it happens.",
      duration: 15_000,
      action: { label: "Listen", onClick: () => openLive(true) },
      cancel: { label: "Read", onClick: () => openLive(false) },
    });
    try {
      if (
        document.hidden &&
        typeof Notification !== "undefined" &&
        Notification.permission === "granted"
      )
        new Notification(`${call.name} picked up the AI's call`, { tag: `ai-${call.callId}` });
    } catch {
      // A bonus: the bar and the message on screen say the same.
    }
  }, [call, talking, openLive]);

  return (
    <Ctx.Provider value={{ queue, openLive, openBorrower }}>
      {children}
      {windowOpen && (
        <LiveWindow
          call={call}
          sound={sound}
          onListen={() => openLive(true)}
          onMute={stopSound}
          onOpen={openBorrower}
          onClose={() => {
            stopSound();
            setWindowOpen(false);
          }}
        />
      )}
      <Sheet open={!!profile} onOpenChange={(o) => !o && setProfile(null)}>
        <SheetContent
          side="right"
          className="flex w-full max-w-2xl flex-col overflow-hidden p-0 sm:max-w-2xl"
        >
          {profile && (
            <DebtorProfile d={profile} onClose={() => setProfile(null)} initialTab="ai" />
          )}
        </SheetContent>
      </Sheet>
    </Ctx.Provider>
  );
}

const PHASE: Record<AiLiveCall["phase"], string> = {
  starting: "Starting the call to",
  ringing: "Ringing",
  talking: "Talking to",
  saving: "Saving the result of",
};

/** Across the top of every manager page while the AI has work. */
export function AiLiveBar() {
  const { queue, openLive } = useAiWork();
  const navigate = useNavigate();
  const call = queue.live;
  const talking = call?.phase === "talking";
  const now = useNow(queue.running && !!call);
  if (!queue.running) return null;
  const day = countAiDay(queue.items);
  const since = call ? Date.parse((talking && call.answeredAt) || call.startedAt) : now;
  return (
    <div
      role="status"
      className={cn(
        "sticky top-0 z-30 mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border px-4 py-2.5 text-sm shadow-sm",
        talking
          ? "border-success bg-[color-mix(in_oklab,var(--success)_16%,var(--card))]"
          : "border-border bg-card",
      )}
    >
      <span className="flex min-w-0 items-center gap-2">
        <span className="relative flex h-2.5 w-2.5 flex-shrink-0">
          {talking && (
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-success opacity-75" />
          )}
          <span
            className={cn(
              "relative inline-flex h-2.5 w-2.5 rounded-full",
              talking ? "bg-success" : call ? "bg-amber-500" : "bg-muted-foreground",
            )}
          />
        </span>
        <span className="truncate">
          {call ? (
            <>
              AI: {PHASE[call.phase]} <strong>{call.name}</strong>{" "}
              {call.phase !== "saving" && (
                <span className="tabular-nums">{clock((now - since) / 1000)}</span>
              )}
            </>
          ) : (
            "AI: next call in about a minute"
          )}
        </span>
      </span>
      <button
        type="button"
        className="text-xs text-muted-foreground hover:underline"
        onClick={() => void navigate({ to: "/manager/queue", search: { tab: "ai" } as never })}
      >
        {day.called} called · {day.talked} {day.talked === 1 ? "conversation" : "conversations"} ·{" "}
        {day.noTalk} no conversation · {day.voicemail} voicemail · {day.waiting} waiting
      </button>
      <span className="ml-auto flex items-center gap-2">
        {talking && (
          <>
            <Button size="sm" className="h-7 gap-1.5 text-xs" onClick={() => openLive(true)}>
              <Headphones className="h-3.5 w-3.5" /> Listen
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-7 gap-1.5 text-xs"
              onClick={() => openLive(false)}
            >
              <FileText className="h-3.5 w-3.5" /> Read live
            </Button>
          </>
        )}
        {day.waiting > 0 && (
          <Button
            size="sm"
            variant="outline"
            className="h-7 gap-1.5 text-xs"
            onClick={() => void queue.stop()}
          >
            <Square className="h-3 w-3" /> Stop AI calls
          </Button>
        )}
      </span>
    </div>
  );
}

type Line = { who: "ai" | "borrower"; text: string; at: number };

/** The call going on: its words and its sound. Moves on to the next one by itself. */
function LiveWindow({
  call,
  sound,
  onListen,
  onMute,
  onOpen,
  onClose,
}: {
  call: AiLiveCall | null;
  sound: LiveSound | null;
  onListen: () => void;
  onMute: () => void;
  onOpen: (debtorId: string) => void;
  onClose: () => void;
}) {
  // The last one that was answered stays readable until somebody else picks up.
  const [shown, setShown] = useState<AiLiveCall | null>(call);
  const [lines, setLines] = useState<Line[]>([]);
  const [wordsOff, setWordsOff] = useState(false);
  const [heard, setHeard] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const live = call?.phase === "talking";
  useEffect(() => {
    if (!call || (shown && call.phase !== "talking" && call.callId !== shown.callId)) return;
    if (call.callId !== shown?.callId) {
      setLines([]);
      setHeard(false);
      setWordsOff(false);
    }
    setShown(call);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [call]);

  const callId = live ? call.callId : "";
  const debtorId = live ? call.debtorId : "";
  useEffect(() => {
    if (!callId) return;
    let gone = false;
    let from = -1;
    let timer: ReturnType<typeof setTimeout>;
    const step = async () => {
      try {
        const r = await watchAiCall({
          data: {
            accessToken: await getAccessToken(),
            callId,
            debtorId,
            from: sound ? from : null,
          },
        });
        if (gone) return;
        if (r) {
          setHeard(true);
          setLines(r.lines);
          setWordsOff(r.wordsOff);
          if (sound) {
            sound.add(r.sound);
            from = r.next;
          }
        }
      } catch {
        // The next step tries again.
      }
      if (!gone) timer = setTimeout(() => void step(), sound ? 900 : 1500);
    };
    void step();
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [callId, debtorId, sound]);
  useEffect(() => {
    // Braces matter: newer Chrome returns a promise here, which React would take for a clean-up.
    end.current?.scrollIntoView({ block: "nearest" });
  }, [lines.length]);

  const now = useNow(live);
  const age = live && call.answeredAt ? (now - Date.parse(call.answeredAt)) / 1000 : 0;
  return (
    <section
      aria-label="AI call, live"
      className="fixed bottom-4 right-4 z-50 flex max-h-[70vh] w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xl sm:w-[400px]"
    >
      <header
        className={cn(
          "flex items-start gap-2 border-b border-border px-4 py-3",
          live && "bg-success/10",
        )}
      >
        <BotMessageSquare
          className={cn(
            "mt-0.5 h-4 w-4 flex-shrink-0",
            live ? "text-success" : "text-muted-foreground",
          )}
        />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold">{shown?.name ?? "No AI call yet"}</div>
          <div className="text-xs text-muted-foreground">
            {live ? (
              <span className="font-medium text-success">Live · {clock(age)}</span>
            ) : shown && call?.callId === shown.callId && call.phase !== "saving" ? (
              "Ringing"
            ) : shown ? (
              "Call ended"
            ) : (
              "It opens here when a borrower picks up."
            )}
            {shown && ` · ${formatINR(shown.amount)}`}
          </div>
        </div>
        <button type="button" aria-label="Close" onClick={onClose} className="p-0.5">
          <X className="h-4 w-4 text-muted-foreground" />
        </button>
      </header>

      <div className="min-h-32 flex-1 space-y-2.5 overflow-y-auto px-4 py-3 text-sm">
        {lines.map((l, i) => (
          <div key={i} className={cn("flex", l.who === "borrower" && "justify-end")}>
            <div
              className={cn(
                "max-w-[85%] rounded-lg px-3 py-1.5",
                l.who === "ai" ? "bg-muted" : "bg-primary/10",
              )}
            >
              <div className="text-[11px] font-semibold text-muted-foreground">
                {l.who === "ai" ? "AI" : "Borrower"} · {clock(l.at)}
              </div>
              {l.text}
            </div>
          </div>
        ))}
        {!lines.length && (
          <p className="text-xs text-muted-foreground">
            {!live
              ? "Waiting for a borrower to pick up."
              : heard
                ? "The words appear a few seconds after they are said."
                : age > 12
                  ? "The live sound of this call is not reaching SamvadX. The recording and every word will be on the borrower's profile after the call."
                  : "Connecting…"}
          </p>
        )}
        {wordsOff && (
          <p className="text-xs text-warning-foreground">
            Some words could not be written live. You can still listen, and the full conversation is
            on the borrower's profile after the call.
          </p>
        )}
        <div ref={end} />
      </div>

      <footer className="flex items-center gap-2 border-t border-border px-4 py-2.5">
        {sound ? (
          <Button size="sm" variant="outline" className="h-8 gap-1.5 text-xs" onClick={onMute}>
            <Square className="h-3 w-3" /> Stop listening
          </Button>
        ) : (
          <Button size="sm" className="h-8 gap-1.5 text-xs" onClick={onListen}>
            <Headphones className="h-3.5 w-3.5" /> Listen
          </Button>
        )}
        {shown && (
          <Button
            size="sm"
            variant="outline"
            className="h-8 text-xs"
            onClick={() => onOpen(shown.debtorId)}
          >
            Open borrower
          </Button>
        )}
        <span className="ml-auto text-[11px] text-muted-foreground">
          {sound ? "Nobody on the call hears you" : ""}
        </span>
      </footer>
    </section>
  );
}
