// AI calls in Call Queue (pilot, 2026-12-16). Shows only for accounts in a portfolio SamvadX has
// switched AI calls on for; everyone else's Call Queue is unchanged (getAiQueue answers "off").
// The server works the list one call at a time, so this page may be closed while it runs.
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { getAccessToken } from "@/lib/access-token";
import {
  addToAiQueue,
  getAiLive,
  getAiQueue,
  stopAiQueue,
  type AiLiveStatus,
  type AiQueueItem,
  type AiQueueView,
} from "@/lib/ai-queue-actions.server";
import { errorText } from "@/lib/app-error";
import { refreshDispositions } from "@/lib/disposition-store";

const isOpen = (i: AiQueueItem) => i.status === "waiting" || i.status === "calling";
const OFF: AiLiveStatus = { available: false, call: null, calls: [], waiting: 0, version: "" };

/** The AI's list and the call going on, for every manager page (AiQueueProvider holds the one copy).
 *  Asks often only while the AI is working, and never again where AI calls are off. */
export function useAiQueueState(onResult: (i: AiQueueItem) => void) {
  const [view, setView] = useState<AiQueueView>({ portfolioIds: [], portfolios: [], items: [] });
  const [live, setLive] = useState<AiLiveStatus>(OFF);
  const openIds = useRef(new Set<string>());
  const version = useRef("");
  const tell = useRef(onResult);
  tell.current = onResult;

  const load = useCallback(async () => {
    try {
      const v = await getAiQueue({ data: { accessToken: await getAccessToken() } });
      // A call that just finished has written its result on the borrower: reload the queue's rows.
      const finished = v.items.filter((i) => i.status === "done" && openIds.current.has(i.id));
      openIds.current = new Set(v.items.filter(isOpen).map((i) => i.id));
      setView(v);
      if (finished.length) void refreshDispositions({ wrote: true });
      for (const i of finished) if (i.answered) tell.current(i);
    } catch {
      // Keeps what is on screen; the next check tries again.
    }
  }, []);
  const check = useCallback(async () => {
    try {
      const l = await getAiLive({ data: { accessToken: await getAccessToken() } });
      setLive(l);
      if (l.available && l.version !== version.current) {
        version.current = l.version;
        await load();
      }
    } catch {
      // As above.
    }
  }, [load]);

  const running = live.waiting > 0 || !!live.call || view.items.some(isOpen);
  useEffect(() => {
    void check();
  }, [check]);
  useEffect(() => {
    if (!live.available) return;
    const t = setInterval(() => void check(), running ? 3_000 : 20_000);
    return () => clearInterval(t);
  }, [running, live.available, check]);

  const add = async (debtorIds: string[]) => {
    try {
      const r = await addToAiQueue({ data: { accessToken: await getAccessToken(), debtorIds } });
      if (r.added)
        toast.success(`${r.added} ${r.added === 1 ? "account" : "accounts"} given to the AI.`);
      else toast("Already waiting for the AI.");
    } catch (e) {
      toast.error(errorText(e, "Could not start the AI calls"));
    }
    version.current = "";
    await check();
  };
  const stop = async () => {
    try {
      const r = await stopAiQueue({ data: { accessToken: await getAccessToken() } });
      toast(
        [
          r.stopped &&
            `${r.stopped} waiting ${r.stopped === 1 ? "account" : "accounts"} taken back.`,
          r.campaigns &&
            `${r.campaigns} ${r.campaigns === 1 ? "campaign" : "campaigns"} paused: resume under Campaigns.`,
        ]
          .filter(Boolean)
          .join(" ")
          .concat(r.stopped || r.campaigns ? " A call already going on will finish." : "") ||
          "No accounts were waiting.",
      );
    } catch (e) {
      toast.error(errorText(e, "Could not stop the AI calls"));
    }
    version.current = "";
    await check();
  };

  return {
    items: view.items,
    live: live.call,
    /** Every AI call going on, one per AI line (a server from before lines sends none). */
    liveCalls: live.calls ?? (live.call ? [live.call] : []),
    running,
    /** Why the list is waiting for want of a number (the AI's daily limit, none given yet). */
    noNumber: live.noNumber ?? null,
    /** Today's open entry of an account: waiting or on call. */
    stateOf: (debtorId: string) => view.items.find((i) => i.debtorId === debtorId && isOpen(i)),
    /** Today's newest entry of an account, finished or not. */
    latestOf: (debtorId: string) => view.items.filter((i) => i.debtorId === debtorId).at(-1),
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

export type AiQueue = ReturnType<typeof useAiQueueState>;
