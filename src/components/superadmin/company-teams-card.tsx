// Superadmin → company → Users: a company's teams. The company can't rename, re-assign or delete a
// team once it exists; it asks SamvadX, who does it here (company-teams.server.ts).
import { useCallback, useEffect, useState } from "react";
import { Loader2, Trash2, UsersRound } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { getAccessToken } from "@/lib/access-token";
import { errorText } from "@/lib/app-error";
import {
  deleteCompanyTeam,
  getCompanyTeams,
  updateCompanyTeam,
  type CompanyTeam,
} from "@/lib/company-teams.server";

type Manager = { id: string; name: string };

export function CompanyTeamsCard({ clientId }: { clientId: string }) {
  const [data, setData] = useState<{ teams: CompanyTeam[]; managers: Manager[] } | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await getCompanyTeams({ data: { accessToken: await getAccessToken(), clientId } }));
    } catch (e) {
      toast.error(errorText(e, "Could not load the teams"));
    }
  }, [clientId]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Card>
      <CardHeader className="border-b border-border pb-3">
        <CardTitle className="flex items-center gap-2 text-sm font-semibold">
          <UsersRound className="h-4 w-4 text-primary" />
          Teams
        </CardTitle>
        <p className="mt-0.5 text-xs text-muted-foreground">
          The company can create teams and change their agents. Only you can rename a team, change
          its manager or delete it.
        </p>
      </CardHeader>
      <CardContent className="space-y-2 pt-4">
        {!data ? (
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        ) : data.teams.length === 0 ? (
          <p className="text-xs text-muted-foreground">No teams yet.</p>
        ) : (
          data.teams.map((t) => (
            <TeamRow
              key={`${t.id}|${t.name}|${t.managerId}`}
              team={t}
              managers={data.managers}
              clientId={clientId}
              onChanged={load}
            />
          ))
        )}
      </CardContent>
    </Card>
  );
}

function TeamRow({
  team,
  managers,
  clientId,
  onChanged,
}: {
  team: CompanyTeam;
  managers: Manager[];
  clientId: string;
  onChanged: () => Promise<void>;
}) {
  const [name, setName] = useState(team.name);
  const [managerId, setManagerId] = useState(team.managerId ?? "");
  const [busy, setBusy] = useState(false);
  const changed = name.trim() !== team.name || managerId !== (team.managerId ?? "");

  const run = async (action: (accessToken: string) => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await action(await getAccessToken());
      toast.success(done);
      await onChanged();
    } catch (e) {
      toast.error(errorText(e, "Could not change the team"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <Input
        value={name}
        onChange={(e) => setName(e.target.value)}
        aria-label={`Name of team ${team.name}`}
        className="h-8 w-56 text-xs"
      />
      <Select value={managerId} onValueChange={setManagerId}>
        <SelectTrigger className="h-8 w-48 text-xs" aria-label={`Manager of team ${team.name}`}>
          <SelectValue placeholder="Pick a manager" />
        </SelectTrigger>
        <SelectContent>
          {managers.map((m) => (
            <SelectItem key={m.id} value={m.id}>
              {m.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <span className="text-muted-foreground">
        {team.agents} agent{team.agents === 1 ? "" : "s"} · {team.portfolios} portfolio
        {team.portfolios === 1 ? "" : "s"}
      </span>
      <Button
        size="sm"
        className="ml-auto h-8 text-xs"
        disabled={busy || !changed || !name.trim() || !managerId}
        onClick={() =>
          run(
            (accessToken) =>
              updateCompanyTeam({
                data: { accessToken, clientId, teamId: team.id, name: name.trim(), managerId },
              }),
            "Team changed",
          )
        }
      >
        Save
      </Button>
      <Button
        size="sm"
        variant="ghost"
        className="h-8 text-destructive"
        aria-label={`Delete team ${team.name}`}
        title={team.portfolios ? "A team with portfolios can't be deleted" : "Delete team"}
        disabled={busy || team.portfolios > 0}
        onClick={() => {
          if (!window.confirm(`Delete "${team.name}"? This can't be undone.`)) return;
          void run(
            (accessToken) =>
              deleteCompanyTeam({ data: { accessToken, clientId, teamId: team.id } }),
            "Team deleted",
          );
        }}
      >
        <Trash2 className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
}
