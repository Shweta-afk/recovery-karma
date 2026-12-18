// Manager → Call Queue → AI Queue (user, 2026-12-18): the ordinary Call Queue screen, same filters and
// columns, with the AI doing the calling on its own extension while the manager keeps working. The
// server runs the list (ai-agent/queue.server.ts), so the page may be closed.
import { useState } from "react";
import { useAiWork } from "@/components/ai-calls/ai-live";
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
  const portfolio = queue.portfolios.find((p) => p.id === chosen) ?? queue.portfolios[0];
  if (!portfolio) return null;
  return (
    <div className="space-y-4">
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
        <Select value={whose} onValueChange={(v) => setWhose(v as "mine" | "team")}>
          <SelectTrigger className="h-9 w-44 text-sm" aria-label="Whose accounts">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="mine">My accounts</SelectItem>
            <SelectItem value="team">Whole team&apos;s</SelectItem>
          </SelectContent>
        </Select>
        <span className="text-xs text-muted-foreground">
          {portfolio.isTest
            ? "Made-up borrowers on our own phones."
            : "Real borrowers. Nobody spoken to today is called, and nobody more than twice a day."}
        </span>
      </div>
      <CallQueueContent
        agentId={whose === "mine" ? managerId : [...new Set([managerId, ...agentIds])]}
        agentName={whose === "mine" ? undefined : "Whole Team"}
        aiQueue={queue}
        aiPortfolio={portfolio}
      />
    </div>
  );
}
