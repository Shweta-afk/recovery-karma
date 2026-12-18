// Accounts the AI spoke to that now need a person, each with a suggested agent (2026-12-18).
import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { HANDOFF_TEXT } from "@/lib/ai-agent/handoff-rules";
import {
  decideAiHandoff,
  getAiHandoffs,
  setAiAutoAssign,
  type HandoffRow,
} from "@/lib/ai-handoff-actions.server";
import { getAccessToken } from "@/lib/access-token";
import { errorText } from "@/lib/app-error";

export function AiHandoffs({ refreshKey }: { refreshKey: string }) {
  const [view, setView] = useState<{ automatic: boolean; rows: HandoffRow[] } | null>(null);
  const load = useCallback(async () => {
    try {
      setView(await getAiHandoffs({ data: { accessToken: await getAccessToken() } }));
    } catch (e) {
      toast.error(errorText(e, "Could not load the accounts waiting for an agent."));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load, refreshKey]);
  if (!view) return null;

  const setAutomatic = async (on: boolean) => {
    setView({ ...view, automatic: on });
    try {
      await setAiAutoAssign({ data: { accessToken: await getAccessToken(), on } });
    } catch (e) {
      setView({ ...view, automatic: !on });
      toast.error(errorText(e, "Could not change this."));
    }
  };

  return (
    <Card className={view.rows.length ? "p-4" : "px-4 py-2.5"}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Needs an agent ({view.rows.length})</h2>
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={view.automatic} onCheckedChange={(on) => void setAutomatic(on)} />
          Give to the suggested agent automatically
        </label>
      </div>
      {view.rows.length > 0 && (
        <>
          <p className="mb-2 text-sm text-muted-foreground">
            Borrowers who asked the AI for a settlement or a person. The agent gets the account, the
            call back and a message.
          </p>
          <div className="divide-y divide-border">
            {view.rows.map((r) => (
              <Row key={r.id} row={r} onDone={load} />
            ))}
          </div>
        </>
      )}
    </Card>
  );
}

function Row({ row, onDone }: { row: HandoffRow; onDone: () => Promise<void> }) {
  const [agentId, setAgentId] = useState(row.suggestedId ?? "");
  const [busy, setBusy] = useState(false);
  const decide = async (to: string | null) => {
    setBusy(true);
    try {
      await decideAiHandoff({
        data: { accessToken: await getAccessToken(), handoffId: row.id, agentId: to },
      });
      const name = row.team.find((a) => a.id === to)?.name;
      toast.success(name ? `${row.name} given to ${name}.` : "Taken off the list.");
    } catch (e) {
      toast.error(errorText(e, "Could not do this."));
    } finally {
      await onDone();
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 text-sm">
      <div className="min-w-60 flex-1">
        <p className="font-medium">
          {row.name} <Badge variant="outline">{HANDOFF_TEXT[row.reason]}</Badge>
        </p>
        {row.summary && <p className="text-xs text-muted-foreground">{row.summary}</p>}
        {row.callbackAt && (
          <p className="text-xs text-muted-foreground">Call back agreed for {row.callbackAt}</p>
        )}
      </div>
      <div className="w-56">
        <Select value={agentId} onValueChange={setAgentId}>
          <SelectTrigger className="h-9" aria-label={`Agent for ${row.name}`}>
            <SelectValue placeholder="Choose an agent" />
          </SelectTrigger>
          <SelectContent>
            {row.team.map((a) => (
              <SelectItem key={a.id} value={a.id}>
                {a.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {row.why && agentId === row.suggestedId && (
          <p className="mt-1 text-xs text-muted-foreground">Suggested: {row.why}</p>
        )}
      </div>
      <div className="flex gap-2">
        <Button size="sm" disabled={busy || !agentId} onClick={() => void decide(agentId)}>
          {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
          Give account
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void decide(null)}>
          Not needed
        </Button>
      </div>
    </div>
  );
}
