import { useCallback, useEffect, useState } from "react";
import { Bot, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { ListSearch, useListSearch } from "@/components/superadmin/list-search";
import { getAccessToken } from "@/lib/access-token";
import { errorText } from "@/lib/app-error";
import { getAiCompanies, setCompanyAi, type AiCompanyRow } from "@/lib/ai-settings-actions.server";

/** Superadmin → AI Calls (every company) and company → Settings (just that one): who has AI
 *  calling, how much of it, and what each still needs. */
export function AiCompaniesCard({ clientId }: { clientId?: string }) {
  const [data, setData] = useState<{
    agents: number;
    free: number;
    rows: AiCompanyRow[];
  } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await getAiCompanies({ data: { accessToken: await getAccessToken(), clientId } }));
      setFailed(null);
    } catch (e) {
      setFailed(errorText(e, "Could not load AI calling."));
    }
  }, [clientId]);
  useEffect(() => {
    void load();
  }, [load]);
  const search = useListSearch(data?.rows ?? [], (r) => r.name);

  return (
    <Card>
      <CardHeader className="border-b border-border pb-3">
        <CardTitle className="flex items-center gap-2 text-sm font-semibold">
          <Bot className="h-4 w-4 text-primary" /> AI calling{clientId ? "" : " by company"}
        </CardTitle>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Off = the company sees nothing of it. The AI agents you assign are that company&apos;s
          own: each makes one call at a time, and no other company can use them. Its admin then
          picks the portfolios, hours and pause.
        </p>
        {data && (
          <p className="mt-1 text-sm font-medium">
            {data.agents - data.free} of {data.agents} AI agents assigned, {data.free} free
          </p>
        )}
      </CardHeader>
      <CardContent className="space-y-3 pt-4">
        {failed && (
          <p className="text-sm text-destructive">
            {failed}{" "}
            <Button size="sm" variant="outline" onClick={() => void load()}>
              Try again
            </Button>
          </p>
        )}
        {!data && !failed && <Loader2 className="h-4 w-4 animate-spin" />}
        {data && !clientId && (
          <ListSearch
            query={search.query}
            setQuery={search.setQuery}
            placeholder="Search companies…"
            shown={search.shown.length}
            total={data.rows.length}
          />
        )}
        {data && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr>
                  <th className="py-2 pr-3">AI calling</th>
                  {!clientId && <th className="pr-3">Company</th>}
                  <th className="pr-3">AI agents</th>
                  <th className="pr-3">Minutes a month</th>
                  <th className="pr-3">Used this month</th>
                  <th className="pr-3">Calls today</th>
                  <th className="pr-3">Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {search.shown.map((r) => (
                  <CompanyRow
                    key={`${r.id} ${r.on} ${r.maxCalls} ${r.monthlyMinutes}`}
                    row={r}
                    agents={data.agents}
                    single={!!clientId}
                    onSaved={load}
                  />
                ))}
              </tbody>
            </table>
            {!search.shown.length && (
              <p className="py-3 text-sm text-muted-foreground">
                {clientId ? "Approve this company first." : "No company matches."}
              </p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function CompanyRow({
  row: r,
  agents,
  single,
  onSaved,
}: {
  row: AiCompanyRow;
  agents: number;
  single: boolean;
  onSaved: () => Promise<void>;
}) {
  const [max, setMax] = useState(String(r.maxCalls));
  const [minutes, setMinutes] = useState(r.monthlyMinutes?.toString() ?? "");
  const [busy, setBusy] = useState(false);
  const changed = max !== String(r.maxCalls) || minutes !== (r.monthlyMinutes?.toString() ?? "");

  const save = async (on: boolean) => {
    const maxCalls = Number(max);
    const monthlyMinutes = minutes.trim() ? Number(minutes) : null;
    if (!Number.isInteger(maxCalls) || maxCalls < 1 || maxCalls > agents) {
      toast.error(`AI agents must be 1 to ${agents}.`);
      return;
    }
    if (monthlyMinutes !== null && (!Number.isInteger(monthlyMinutes) || monthlyMinutes < 1)) {
      toast.error("Minutes must be a whole number, or blank for no limit.");
      return;
    }
    if (on && !r.on) {
      if (
        !window.confirm(
          `Turn on AI calling for ${r.name}?\n\nTheir admin will be able to have the AI ring real borrowers. Check first that the AI service and their lender allow it.`,
        )
      )
        return;
    }
    if (
      !on &&
      r.on &&
      !window.confirm(
        `Turn off AI calling for ${r.name}? Accounts waiting for the AI are taken off its list.`,
      )
    )
      return;
    setBusy(true);
    try {
      const { stopped } = await setCompanyAi({
        data: { accessToken: await getAccessToken(), clientId: r.id, on, maxCalls, monthlyMinutes },
      });
      toast.success(
        on === r.on
          ? `${r.name}: saved`
          : `${r.name}: AI calling ${on ? "on" : "off"}${stopped ? `, ${stopped} waiting accounts taken off` : ""}`,
      );
      await onSaved();
    } catch (e) {
      toast.error(errorText(e, "Could not save."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <tr className="border-t border-border align-top">
      <td className="py-2.5 pr-3">
        <Switch
          checked={r.on}
          disabled={busy}
          onCheckedChange={(v) => void save(v)}
          aria-label={`AI calling for ${r.name}`}
        />
      </td>
      {!single && <td className="py-2.5 pr-3 font-medium">{r.name}</td>}
      <td className="py-1.5 pr-3">
        <Input
          className="h-8 w-16"
          inputMode="numeric"
          value={max}
          onChange={(e) => setMax(e.target.value)}
          aria-label="AI agents assigned"
        />
      </td>
      <td className="py-1.5 pr-3">
        <Input
          className="h-8 w-28"
          inputMode="numeric"
          placeholder="No limit"
          value={minutes}
          onChange={(e) => setMinutes(e.target.value)}
          aria-label="AI minutes a month"
        />
      </td>
      <td className="whitespace-nowrap py-2.5 pr-3 tabular-nums">
        {r.usage.minutesMonth.toLocaleString("en-IN")} min ·{" "}
        {r.usage.callsMonth.toLocaleString("en-IN")} calls
      </td>
      <td className="py-2.5 pr-3 tabular-nums">{r.usage.callsToday.toLocaleString("en-IN")}</td>
      <td className="py-2.5 pr-3 text-xs">
        {r.on && r.paused && <Badge variant="outline">Paused by their admin</Badge>}
        {r.on && !r.needs.length && !r.paused && <Badge>Ready</Badge>}
        {r.needs.length > 0 && (
          <span className="text-muted-foreground">Still needs: {r.needs.join("; ")}</span>
        )}
        {!r.on && !r.needs.length && <span className="text-muted-foreground">Off</span>}
      </td>
      <td className="py-1.5">
        {changed && (
          <Button size="sm" disabled={busy} onClick={() => void save(r.on)}>
            Save
          </Button>
        )}
      </td>
    </tr>
  );
}
