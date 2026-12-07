// Browser side of getEarlierCalls (earlier-calls.server.ts): calls logged on earlier uploads of
// the same loan, shown read-only beside the row's own calls.
import { useEffect, useState } from "react";
import { getAccessToken } from "./access-token";
import { isUuid } from "./disposition-store";
import { getEarlierCalls } from "./earlier-calls.server";

export interface EarlierCall {
  id: string;
  time: string;
  outcome: string;
  reason: string | null;
  notes: string;
  agentName: string;
  durationSeconds: number | null;
  dialMode: string | null;
  callType: string | null;
  promiseAmount: number | null;
  promiseDate: string | null;
  /** The upload (portfolio) the call was logged on. */
  portfolioName: string;
}

const cache = new Map<string, EarlierCall[]>();

/** Earlier-upload calls for this borrower row; [] until loaded, and on any error. */
export function useEarlierCalls(debtorId: string | undefined): EarlierCall[] {
  const [calls, setCalls] = useState<EarlierCall[]>(() =>
    debtorId ? (cache.get(debtorId) ?? []) : [],
  );
  useEffect(() => {
    if (!debtorId || !isUuid(debtorId)) {
      setCalls([]);
      return;
    }
    setCalls(cache.get(debtorId) ?? []);
    let live = true;
    (async () => {
      try {
        const rows = await getEarlierCalls({
          data: { accessToken: await getAccessToken(), debtorId },
        });
        cache.set(debtorId, rows);
        if (live) setCalls(rows);
      } catch (e) {
        console.warn("[earlier-calls] load failed:", e);
      }
    })();
    return () => {
      live = false;
    };
  }, [debtorId]);
  return calls;
}
