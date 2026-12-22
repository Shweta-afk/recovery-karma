// Manager → Call Queue → AI Queue → "AI results" (user, 2026-12-22): the second queue, by what the AI
// recorded on each account's latest AI call. The first queue (Call Queue screen) goes by the agents'
// dispositions. Rules in lib/ai-agent/results-queue.ts.
import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, RefreshCw, Search, Zap } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useAiWork } from "@/components/ai-calls/ai-live";
import { aiCallTime, aiResultLabel } from "@/components/ai-calls/ai-words";
import { getAiResults } from "@/lib/ai-queue-actions.server";
import { aiCallGroup, whyResult, type AiCallGroup } from "@/lib/ai-agent/live-rules";
import {
  AI_RESULT_FILTERS,
  answered,
  countResultFilters,
  inPeriod,
  inResultFilter,
  matchesSearch,
  type AiResultRow,
} from "@/lib/ai-agent/results-queue";
import { getAccessToken } from "@/lib/access-token";
import { errorText } from "@/lib/app-error";
import { todayIstKey } from "@/lib/date-filter";
import { formatINR } from "@/lib/mock-debtors";
import { cn } from "@/lib/utils";

const GROUP_LOOK: Record<AiCallGroup, string> = {
  talked: "border-success/40 bg-success/10 text-success",
  no_talk: "border-amber-500/40 bg-amber-500/10 text-amber-600",
  voicemail: "border-violet-500/40 bg-violet-500/10 text-violet-500",
  no_answer: "border-border bg-muted text-muted-foreground",
};

const PERIODS = [
  ["today", "Today"],
  ["7d", "Last 7 days"],
  ["all", "All time"],
] as const;

const agreed = (r: AiResultRow) =>
  r.promiseAmount
    ? `${formatINR(r.promiseAmount)}${r.promiseDate ? ` by ${r.promiseDate}` : ""}`
    : r.callbackAt
      ? `Call back ${r.callbackAt}`
      : "";

export function AiResultsQueue({ portfolioId }: { portfolioId: string }) {
  const { queue, openBorrower } = useAiWork();
  const [rows, setRows] = useState<AiResultRow[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [period, setPeriod] = useState<string>("all");
  const [filter, setFilter] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setFailed(null);
    try {
      setRows(await getAiResults({ data: { accessToken: await getAccessToken(), portfolioId } }));
    } catch (e) {
      setFailed(errorText(e, "Could not load the AI results."));
    }
  }, [portfolioId]);
  useEffect(() => {
    setRows(null);
    void load();
  }, [load]);
  // A call that just finished moves its account here.
  const finished = queue.items.filter((i) => i.status === "done").length;
  useEffect(() => {
    if (finished) void load();
  }, [finished, load]);

  const today = todayIstKey();
  const inTime = useMemo(
    () => (rows ?? []).filter((r) => inPeriod(r, period, today) && matchesSearch(r, search)),
    [rows, period, today, search],
  );
  const counts = useMemo(() => countResultFilters(inTime), [inTime]);
  const shown = inTime.filter((r) => inResultFilter(r, filter));

  const callAgain = async () => {
    const free = shown.filter((r) => !queue.stateOf(r.debtorId)).map((r) => r.debtorId);
    if (!free.length) {
      toast("These accounts are already waiting for the AI.");
      return;
    }
    if (!window.confirm(`The AI will call these ${free.length} accounts again. Start?`)) return;
    setBusy(true);
    try {
      await queue.add(free);
    } catch (e) {
      toast.error(errorText(e, "Could not start the AI calls"));
    } finally {
      setBusy(false);
    }
  };

  if (failed)
    return (
      <Card className="p-4 text-sm text-destructive">
        {failed}{" "}
        <Button size="sm" variant="outline" onClick={() => void load()}>
          Try again
        </Button>
      </Card>
    );
  if (!rows) return <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />;

  const chip = (key: string | null, label: string, n: number) => (
    <button
      key={key ?? "all"}
      type="button"
      onClick={() => setFilter(key)}
      aria-pressed={filter === key}
      className={cn(
        "rounded-full border px-3 py-1 text-xs",
        filter === key
          ? "border-foreground bg-foreground text-background"
          : "border-border text-muted-foreground hover:bg-muted",
      )}
    >
      {label} <span className="tabular-nums">{n}</span>
    </button>
  );

  return (
    <section className="space-y-3" aria-label="AI results">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-md border border-border p-0.5">
          {PERIODS.map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setPeriod(k)}
              aria-pressed={period === k}
              className={cn(
                "rounded px-2.5 py-1 text-xs",
                period === k ? "bg-muted font-medium text-foreground" : "text-muted-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="relative">
          <Search className="absolute left-2 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Name or loan ID"
            className="h-8 w-56 pl-7 text-sm"
            aria-label="Search AI results"
          />
        </div>
        <Button size="sm" variant="ghost" onClick={() => void load()} className="gap-1">
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </Button>
        <div className="ml-auto">
          <Button
            size="sm"
            disabled={busy || !shown.length}
            onClick={() => void callAgain()}
            className="gap-1.5 bg-success text-success-foreground hover:bg-success/90"
          >
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Zap className="h-3.5 w-3.5" />
            )}
            AI call these {shown.length} again
          </Button>
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex flex-wrap gap-1.5" aria-label="How the call went">
          {chip(null, "All", inTime.length)}
          {AI_RESULT_FILTERS.slice(0, 4).map((f) => chip(f.key, f.label, counts[f.key]))}
        </div>
        <div className="flex flex-wrap gap-1.5" aria-label="What the AI recorded">
          {AI_RESULT_FILTERS.slice(4)
            .filter((f) => counts[f.key] > 0 || filter === f.key)
            .map((f) => chip(f.key, f.label, counts[f.key]))}
        </div>
      </div>

      <Card className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="border-b border-border bg-muted/40 text-left text-xs text-muted-foreground">
            <tr>
              <th className="px-3 py-2 font-medium">Borrower</th>
              <th className="px-3 py-2 font-medium">Agent</th>
              <th className="px-3 py-2 font-medium">AI result</th>
              <th className="px-3 py-2 font-medium">What happened</th>
              <th className="px-3 py-2 font-medium">Agreed</th>
              <th className="px-3 py-2 font-medium">Last AI call</th>
              <th className="px-3 py-2 text-right font-medium">AI calls</th>
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && (
              <tr>
                <td colSpan={7} className="px-3 py-6 text-center text-muted-foreground">
                  {rows.length ? "No accounts match." : "The AI hasn't called anyone here yet."}
                </td>
              </tr>
            )}
            {shown.slice(0, 500).map((r) => {
              const g = aiCallGroup(answered(r), r.outcome);
              const why =
                whyResult({
                  answered: answered(r),
                  outcome: r.outcome,
                  summary: r.summary,
                  seconds: r.seconds,
                }) || (answered(r) ? "" : "Nobody picked up.");
              const waiting = queue.stateOf(r.debtorId);
              return (
                <tr key={r.debtorId} className="border-b border-border/60 align-top">
                  <td className="px-3 py-2">
                    <button
                      type="button"
                      className="text-left font-medium text-foreground hover:underline"
                      onClick={() => openBorrower(r.debtorId)}
                    >
                      {r.name}
                    </button>
                    <div className="text-xs text-muted-foreground">
                      {r.loan}
                      {r.amount != null && <> · {formatINR(r.amount)}</>}
                    </div>
                  </td>
                  <td className="px-3 py-2 text-xs text-muted-foreground">{r.agent ?? "—"}</td>
                  <td className="px-3 py-2">
                    <Badge variant="outline" className={cn("text-[11px]", GROUP_LOOK[g])}>
                      {aiResultLabel(r.status, r.outcome)}
                    </Badge>
                    {r.needsHuman && (
                      <div className="mt-1 text-[11px] text-amber-600">Needs a person</div>
                    )}
                    {waiting && (
                      <div className="mt-1 text-[11px] text-muted-foreground">
                        {waiting.status === "calling" ? "AI on the call now" : "Waiting for the AI"}
                      </div>
                    )}
                  </td>
                  <td className="max-w-md px-3 py-2 text-xs text-muted-foreground">{why}</td>
                  <td className="px-3 py-2 text-xs">{agreed(r) || "—"}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-xs text-muted-foreground">
                    {aiCallTime(r.at)}
                    {r.seconds ? ` · ${r.seconds} s` : ""}
                  </td>
                  <td className="px-3 py-2 text-right text-xs tabular-nums">
                    {r.calls}
                    {r.everTalked && g !== "talked" && (
                      <div className="text-[10px] text-success">spoke before</div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {shown.length > 500 && (
          <p className="px-3 py-2 text-xs text-muted-foreground">
            Showing the latest 500 of {shown.length}. Narrow it with the filters or search.
          </p>
        )}
      </Card>
    </section>
  );
}
