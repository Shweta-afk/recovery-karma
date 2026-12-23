// Manager → Call Queue → AI Queue (user, 2026-12-18): the ordinary Call Queue screen, same filters and
// columns, with the AI doing the calling on its own extension while the manager keeps working. The
// server runs the list (ai-agent/queue.server.ts), so the page may be closed.
import { useState } from "react";
import { useAiWork } from "@/components/ai-calls/ai-live";
import { AiHandoffs } from "@/components/ai-calls/ai-handoffs";
import { AiCampaigns } from "@/components/ai-calls/ai-campaigns";
import { AiResultsQueue } from "@/components/ai-calls/ai-results-queue";
import { cn } from "@/lib/utils";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { CallQueueContent } from "@/routes/dashboard.call-queue";

export function AiQueueTab({ managerId, agentIds }: { managerId: string; agentIds: string[] }) {
  const { queue } = useAiWork();
  const [chosen, setChosen] = useState("");
  const [whose, setWhose] = useState<"mine" | "team">("mine");
  // Two queues (user, 2026-12-22): the accounts by the agents' dispositions, and by the AI's own.
  // Campaigns (user, 2026-12-23): AI calls scheduled for chosen days and hours.
  const [view, setView] = useState<"queue" | "results" | "campaigns">("queue");
  const portfolio = queue.portfolios.find((p) => p.id === chosen) ?? queue.portfolios[0];
  if (!portfolio) return null;
  return (
    <div className="space-y-4">
      <AiHandoffs refreshKey={queue.items.map((i) => i.status).join()} />
      <div
        className="flex w-fit max-w-full flex-wrap rounded-md border border-border p-0.5"
        role="tablist"
      >
        {(
          [
            ["queue", "Queue", "by the agents' dispositions"],
            ["results", "AI results", "by what the AI recorded"],
            ["campaigns", "Campaigns", "scheduled AI calls"],
          ] as const
        ).map(([k, label, sub]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={view === k}
            onClick={() => setView(k)}
            className={cn(
              "rounded px-3 py-1.5 text-left text-sm",
              view === k ? "bg-muted font-medium text-foreground" : "text-muted-foreground",
            )}
          >
            {label} <span className="text-xs font-normal text-muted-foreground">· {sub}</span>
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Select value={portfolio.id} onValueChange={setChosen}>
          <SelectTrigger className="h-9 w-64 text-sm" aria-label="Portfolio">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {queue.portfolios.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name}
                {p.isTest ? " (test borrowers)" : ""}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {view === "queue" && (
          <Select value={whose} onValueChange={(v) => setWhose(v as "mine" | "team")}>
            <SelectTrigger className="h-9 w-44 text-sm" aria-label="Whose accounts">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="mine">My accounts</SelectItem>
              <SelectItem value="team">Whole team&apos;s</SelectItem>
            </SelectContent>
          </Select>
        )}
        <span className="text-xs text-muted-foreground">
          {portfolio.isTest
            ? "Made-up borrowers on our own phones."
            : "Real borrowers. Nobody spoken to today is called, and nobody more than twice a day."}
        </span>
      </div>
      {view === "campaigns" ? (
        <AiCampaigns
          portfolioId={portfolio.id}
          waitingWhy={queue.noNumber}
          onNew={() => setView("queue")}
        />
      ) : view === "results" ? (
        <AiResultsQueue portfolioId={portfolio.id} />
      ) : (
        <CallQueueContent
          agentId={whose === "mine" ? managerId : [...new Set([managerId, ...agentIds])]}
          agentName={whose === "mine" ? undefined : "Whole Team"}
          aiQueue={queue}
          aiPortfolio={portfolio}
          onCampaignSaved={() => setView("campaigns")}
        />
      )}
    </div>
  );
}
