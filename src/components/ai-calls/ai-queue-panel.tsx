// What the AI Queue adds to the ordinary Call Queue screen (dashboard.call-queue.tsx, 2026-12-18):
// today's progress, pills that narrow the list to accounts the AI has worked, and each result.
import { useState } from "react";
import { BotMessageSquare, ChevronDown, Headphones, Loader2 } from "lucide-react";
import { BargeButton, useAiWork } from "@/components/ai-calls/ai-live";
import { AiHandoffs } from "@/components/ai-calls/ai-handoffs";
import { aiCallTime, aiResultLabel } from "@/components/ai-calls/ai-words";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  AI_PILLS,
  aiCallGroup,
  countAiDay,
  inAiPill,
  whyResult,
  type AiCallGroup,
  type AiPill,
} from "@/lib/ai-agent/live-rules";
import type { AiQueueItem } from "@/lib/ai-queue-actions.server";
import { formatINR } from "@/lib/mock-debtors";
import { cn } from "@/lib/utils";

const agreed = (i: AiQueueItem) =>
  i.promiseAmount
    ? `${formatINR(i.promiseAmount)}${i.promiseDate ? ` by ${i.promiseDate}` : ""}`
    : i.callbackAt
      ? `Call back ${i.callbackAt}`
      : "";

const GROUP_LOOK: Record<AiCallGroup, string> = {
  talked: "border-success/40 bg-success/10 text-success",
  no_talk: "border-amber-500/40 bg-amber-500/10 text-amber-600",
  voicemail: "border-violet-500/40 bg-violet-500/10 text-violet-500",
  no_answer: "border-border bg-muted text-muted-foreground",
};

/** One account's AI state, as its row shows it. */
export function AiRowBadge({ item }: { item: AiQueueItem | undefined }) {
  const { queue } = useAiWork();
  if (!item) return null;
  if (item.status === "calling") {
    const phase = queue.liveCalls.find((c) => c.debtorId === item.debtorId)?.phase ?? null;
    const talking = phase === "talking";
    return (
      <span
        className={cn(
          "inline-flex items-center gap-1 rounded border px-1 py-px text-[9px] font-bold",
          talking
            ? "border-success bg-success text-success-foreground"
            : "border-amber-500/40 bg-amber-500/15 text-amber-600",
        )}
      >
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />
        {talking ? "AI talking now" : phase === "saving" ? "AI: saving result" : "AI ringing"}
      </span>
    );
  }
  const text =
    item.status === "waiting"
      ? "AI: waiting"
      : item.status === "done"
        ? `AI: ${aiResultLabel(item.answered ? "connected" : "no_answer", item.outcome)}`
        : "AI: not called";
  return (
    <span
      title={item.reason ?? (whyResult(item) || undefined)}
      className={cn(
        "inline-flex max-w-full items-center truncate rounded border px-1 py-px text-[9px] font-bold",
        item.status === "done"
          ? GROUP_LOOK[aiCallGroup(item.answered, item.outcome)]
          : "border-border bg-muted text-muted-foreground",
      )}
    >
      {text}
    </span>
  );
}

/** The AI's button on a row. */
export function AiRowButton({ debtorId, talking }: { debtorId: string; talking: boolean }) {
  const { queue, openLive } = useAiWork();
  const [busy, setBusy] = useState(false);
  const open = queue.stateOf(debtorId);
  if (talking) {
    const call = queue.liveCalls.find((c) => c.debtorId === debtorId);
    return (
      <span className="inline-flex items-center gap-1">
        <Button
          size="sm"
          className="h-7 gap-1 bg-success px-2 text-xs text-success-foreground hover:bg-success/90"
          onClick={() => openLive(true, call?.callId)}
        >
          <Headphones className="h-3 w-3" /> Listen
        </Button>
        {call && <BargeButton call={call} className="px-2" />}
      </span>
    );
  }
  return (
    <Button
      size="sm"
      variant="outline"
      className="h-7 gap-1 px-2 text-xs"
      disabled={busy || !!open}
      onClick={() => {
        setBusy(true);
        void queue.add([debtorId]).finally(() => setBusy(false));
      }}
    >
      {busy ? (
        <Loader2 className="h-3 w-3 animate-spin" />
      ) : (
        <BotMessageSquare className="h-3 w-3" />
      )}
      {open?.status === "calling" ? "Ringing" : open ? "Waiting" : "AI call"}
    </Button>
  );
}

export function AiProgress({
  pill,
  onPill,
}: {
  pill: AiPill | null;
  onPill: (p: AiPill | null) => void;
}) {
  const { queue, openBorrower } = useAiWork();
  const [open, setOpen] = useState(true);
  const items = queue.items;
  const day = countAiDay(items);
  const shown = items
    .filter((i) => (pill ? inAiPill(i, pill) : i.status !== "waiting"))
    .sort((a, b) => (b.finishedAt ?? "9").localeCompare(a.finishedAt ?? "9"));
  const tiles = [
    { label: "Called by the AI", value: String(day.called), sub: `${day.waiting} still waiting` },
    {
      label: day.talked === 1 ? "Conversation" : "Conversations",
      value: String(day.talked),
      sub: `${day.noTalk} more picked up, ${day.voicemail} voicemail`,
      cls: "text-success",
      pill: "talked" as const,
    },
    {
      label: "Promised",
      value: formatINR(day.promisedAmount),
      sub: `${day.promised} ${day.promised === 1 ? "account" : "accounts"}`,
      cls: "text-blue-500",
      pill: "promised" as const,
    },
    {
      label: "Needs a person",
      value: String(day.person),
      sub: `${day.callback} asked for a call back`,
      cls: "text-amber-500",
      pill: "person" as const,
    },
  ];
  return (
    <section className="space-y-3" aria-label="AI calls today">
      {queue.noNumber && (
        <Card className="border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-sm">
          {queue.noNumber} The waiting accounts keep their place.
        </Card>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map((t) => (
          <Card key={t.label} className="overflow-hidden">
            <button
              type="button"
              className="block h-full w-full px-4 py-3 text-left hover:bg-muted/40"
              onClick={() => {
                onPill(t.pill ?? null);
                setOpen(true);
              }}
            >
              <div className={cn("text-xl font-bold tabular-nums", t.cls)}>{t.value}</div>
              <div className="mt-0.5 text-xs font-medium">{t.label}</div>
              <div className="text-[11px] text-muted-foreground">{t.sub}</div>
            </button>
          </Card>
        ))}
      </div>
      {items.length > 0 && (
        <Card className="overflow-hidden">
          <button
            type="button"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm"
          >
            <span className="font-semibold">AI calls today</span>
            <span
              className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted"
              role="progressbar"
              aria-valuenow={day.percent}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="AI calls finished"
            >
              <span className="block h-full bg-success" style={{ width: `${day.percent}%` }} />
            </span>
            <span className="text-xs tabular-nums text-muted-foreground">{day.percent}% done</span>
            <ChevronDown className={cn("h-4 w-4 transition-transform", open && "rotate-180")} />
          </button>
          {open && (
            <>
              <div className="flex flex-wrap gap-1.5 border-t border-border px-4 py-2">
                {([[null, "All"], ...AI_PILLS] as [AiPill | null, string][]).map(([p, label]) => {
                  const n = p ? items.filter((i) => inAiPill(i, p)).length : items.length;
                  if (p && !n && pill !== p) return null;
                  return (
                    <button
                      key={label}
                      type="button"
                      aria-pressed={pill === p}
                      onClick={() => onPill(p)}
                      className={cn(
                        "rounded-full border px-2.5 py-0.5 text-[11px] font-medium",
                        pill === p
                          ? "border-foreground bg-foreground text-background"
                          : "border-border bg-muted/40 text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {label} <span className="opacity-60">{n}</span>
                    </button>
                  );
                })}
              </div>
              <div className="max-h-72 divide-y divide-border overflow-y-auto border-t border-border">
                {shown.map((i) => (
                  <button
                    key={i.id}
                    type="button"
                    onClick={() => openBorrower(i.debtorId)}
                    className="block w-full px-4 py-2 text-left text-sm hover:bg-muted/40"
                  >
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{i.name}</span>
                      <AiRowBadge item={i} />
                      {i.status === "done" && i.finishedAt && (
                        <span className="text-xs text-muted-foreground">
                          {aiCallTime(i.finishedAt)}
                          {i.answered && i.seconds != null && ` · ${i.seconds} s`}
                        </span>
                      )}
                      {agreed(i) && <span className="text-xs">{agreed(i)}</span>}
                      {i.needsHuman && (
                        <Badge variant="outline" className="text-xs text-amber-600">
                          Needs a person
                        </Badge>
                      )}
                    </span>
                    {(i.status === "done" ? whyResult(i) : i.reason) && (
                      <span className="mt-0.5 block text-xs text-muted-foreground">
                        {i.status === "done" ? whyResult(i) : i.reason}
                      </span>
                    )}
                  </button>
                ))}
                {!shown.length && (
                  <p className="px-4 py-3 text-xs text-muted-foreground">
                    {pill ? "No accounts here now." : "The first call is about to start."}
                  </p>
                )}
              </div>
            </>
          )}
        </Card>
      )}
      <AiHandoffs refreshKey={items.map((i) => i.status).join()} />
    </section>
  );
}
