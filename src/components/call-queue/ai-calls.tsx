// AI calls in Call Queue (pilot, 2026-12-16). Shows only for accounts in a portfolio SamvadX has
// switched AI calls on for; everyone else's Call Queue is unchanged (getAiQueue answers "off").
// The server works the list one call at a time, so this page may be closed while it runs.
import { useCallback, useEffect, useRef, useState } from "react";
import { BotMessageSquare, Loader2, Square } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getAccessToken } from "@/lib/access-token";
import {
  addToAiQueue,
  getAiQueue,
  stopAiQueue,
  type AiQueueItem,
  type AiQueueView,
} from "@/lib/ai-queue-actions.server";
import { errorText } from "@/lib/app-error";
import { OUTCOME_META, type CallOutcome } from "@/lib/call-queue/types";
import { refreshDispositions } from "@/lib/disposition-store";
import { formatINR } from "@/lib/mock-debtors";
import { cn } from "@/lib/utils";

const isOpen = (i: AiQueueItem) => i.status === "waiting" || i.status === "calling";

export function useAiQueue() {
  const [view, setView] = useState<AiQueueView>({ portfolioIds: [], portfolios: [], items: [] });
  const openIds = useRef(new Set<string>());

  const load = useCallback(async () => {
    try {
      const v = await getAiQueue({ data: { accessToken: await getAccessToken() } });
      // A call that just finished has written its result on the borrower: reload the queue's rows.
      const finished = v.items.some((i) => i.status === "done" && openIds.current.has(i.id));
      openIds.current = new Set(v.items.filter(isOpen).map((i) => i.id));
      setView(v);
      if (finished) void refreshDispositions({ wrote: true });
    } catch {
      // Keeps what is on screen; the next check tries again.
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);
  const running = view.items.some(isOpen);
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void load(), 5_000);
    return () => clearInterval(t);
  }, [running, load]);

  const add = async (debtorIds: string[]) => {
    try {
      const r = await addToAiQueue({ data: { accessToken: await getAccessToken(), debtorIds } });
      if (r.added)
        toast.success(`${r.added} ${r.added === 1 ? "account" : "accounts"} given to the AI.`);
      else toast("Already waiting for the AI.");
    } catch (e) {
      toast.error(errorText(e, "Could not start the AI calls"));
    }
    await load();
  };
  const stop = async () => {
    try {
      const r = await stopAiQueue({ data: { accessToken: await getAccessToken() } });
      toast(
        r.stopped
          ? `${r.stopped} waiting ${r.stopped === 1 ? "account" : "accounts"} taken back. A call already going on will finish.`
          : "No accounts were waiting.",
      );
    } catch (e) {
      toast.error(errorText(e, "Could not stop the AI calls"));
    }
    await load();
  };

  return {
    items: view.items,
    running,
    isOn: (portfolioId: string | undefined) =>
      !!portfolioId && view.portfolioIds.includes(portfolioId),
    available: view.portfolioIds.length > 0,
    portfolios: view.portfolios,
    /** Made-up test accounts: only these leave the manager's own queue. */
    testPortfolioIds: view.portfolios.filter((p) => p.isTest).map((p) => p.id),
    add,
    stop,
  };
}

export type AiQueue = ReturnType<typeof useAiQueue>;

const STATUS: Record<AiQueueItem["status"], string> = {
  waiting: "Waiting",
  calling: "On call",
  done: "Done",
  failed: "Not called",
  stopped: "Stopped",
};

export function AiCallsPanel({
  items,
  running,
  onStop,
}: {
  items: AiQueueItem[];
  running: boolean;
  onStop: () => void;
}) {
  if (!items.length) return null;
  const left = items.filter((i) => i.status === "waiting").length;
  return (
    <div className="mb-3 overflow-hidden rounded-xl border border-blue-400/30 bg-blue-500/5">
      <div className="flex items-center justify-between gap-2 px-4 py-2.5">
        <div className="flex items-center gap-2 text-sm">
          <BotMessageSquare className="h-4 w-4 text-blue-500" />
          <span className="font-semibold">AI calls today</span>
          <span className="text-xs text-muted-foreground">
            {items.filter((i) => i.status === "done").length} done · {left} waiting
          </span>
        </div>
        {running && (
          <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" onClick={onStop}>
            <Square className="h-3 w-3" /> Stop AI calls
          </Button>
        )}
      </div>
      <div className="max-h-72 divide-y divide-border overflow-y-auto border-t border-border bg-card">
        {items.map((i) => {
          const meta = i.outcome ? OUTCOME_META[i.outcome as CallOutcome] : undefined;
          return (
            <div key={i.id} className="px-4 py-2 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{i.name}</span>
                <Badge variant="outline" className="gap-1 text-xs">
                  {i.status === "calling" && <Loader2 className="h-3 w-3 animate-spin" />}
                  {STATUS[i.status]}
                </Badge>
                {i.status === "done" && meta && (
                  <Badge variant="outline" className={cn("text-xs", meta.cls)}>
                    {/* The borrower's word only: the account is not marked paid. */}
                    {i.outcome === "paid" ? "Says paid" : meta.label}
                  </Badge>
                )}
                {i.promiseAmount != null && (
                  <span className="text-xs">
                    {formatINR(i.promiseAmount)} by {i.promiseDate}
                  </span>
                )}
                {i.callbackAt && <span className="text-xs">Call back {i.callbackAt}</span>}
                {i.needsHuman && (
                  <Badge
                    variant="outline"
                    className="border-amber-400/30 bg-amber-500/10 text-xs text-amber-600"
                  >
                    Needs a person
                  </Badge>
                )}
              </div>
              {(i.status === "done" ? i.summary : i.reason) && (
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {i.status === "done" ? i.summary : i.reason}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
