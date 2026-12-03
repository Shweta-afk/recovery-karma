// Superadmin → company → Users → Teams (2026-12-03). Companies can't rename, re-assign or delete a
// team once it exists (trigger teams_fixed_once_created); they contact SamvadX, who does it here.
import { createServerFn } from "@tanstack/react-start";
import { z, tokenSchema, idSchema } from "./schemas";
import { getSupabaseAdmin, verifySuperadminCaller } from "./supabase-admin.server";
import { logSuperadminActivity } from "./superadmin-actions.server";
import { MAX_TEAMS_PER_MANAGER } from "./team-limits";
import { appError } from "./app-error";

const db = () => getSupabaseAdmin();

async function requireSuperadmin(accessToken: string) {
  const caller = await verifySuperadminCaller(accessToken);
  if (!caller) throw new Error("Not authenticated as superadmin");
  return caller;
}

async function loadTeam(teamId: string, clientId: string) {
  const { data, error } = await db()
    .from("teams")
    .select("id, name, manager_id")
    .eq("id", teamId)
    .eq("client_id", clientId)
    .maybeSingle();
  if (error || !data) throw new Error("That team wasn't found");
  return data;
}

export interface CompanyTeam {
  id: string;
  name: string;
  managerId: string | null;
  agents: number;
  portfolios: number;
}

export const getCompanyTeams = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, clientId: idSchema }).parse(d),
  )
  .handler(
    async ({
      data,
    }): Promise<{ teams: CompanyTeam[]; managers: Array<{ id: string; name: string }> }> => {
      await requireSuperadmin(data.accessToken);
      const [teams, managers, portfolios] = await Promise.all([
        db()
          .from("teams")
          .select("id, name, manager_id, team_agents(agent_id)")
          .eq("client_id", data.clientId)
          .order("name"),
        db()
          .from("agents")
          .select("id, name")
          .eq("client_id", data.clientId)
          .eq("role", "manager")
          .eq("is_active", true)
          .order("name"),
        db()
          .from("portfolios")
          .select("team_id")
          .eq("client_id", data.clientId)
          .not("team_id", "is", null),
      ]);
      const error = teams.error ?? managers.error ?? portfolios.error;
      if (error) throw new Error("Could not load this company's teams");
      const used = new Map<string, number>();
      for (const p of portfolios.data ?? [])
        if (p.team_id) used.set(p.team_id, (used.get(p.team_id) ?? 0) + 1);
      return {
        teams: (teams.data ?? []).map((t) => ({
          id: t.id,
          name: t.name,
          managerId: t.manager_id,
          agents: t.team_agents?.length ?? 0,
          portfolios: used.get(t.id) ?? 0,
        })),
        managers: managers.data ?? [],
      };
    },
  );

export const updateCompanyTeam = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        clientId: idSchema,
        teamId: idSchema,
        name: z.string().trim().min(1).max(100),
        managerId: idSchema,
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireSuperadmin(data.accessToken);
    const team = await loadTeam(data.teamId, data.clientId);
    if (data.managerId !== team.manager_id) {
      const [{ data: manager }, { count }] = await Promise.all([
        db()
          .from("agents")
          .select("id")
          .eq("id", data.managerId)
          .eq("client_id", data.clientId)
          .eq("role", "manager")
          .eq("is_active", true)
          .maybeSingle(),
        db()
          .from("teams")
          .select("id", { count: "exact", head: true })
          .eq("client_id", data.clientId)
          .eq("manager_id", data.managerId),
      ]);
      if (!manager) throw new Error("Pick an active manager of this company");
      if ((count ?? 0) >= MAX_TEAMS_PER_MANAGER)
        throw new Error(`That manager already has ${MAX_TEAMS_PER_MANAGER} teams`);
    }
    const { error } = await db()
      .from("teams")
      .update({ name: data.name, manager_id: data.managerId })
      .eq("id", team.id)
      .eq("client_id", data.clientId);
    if (error) throw appError("SX-5230", "Could not change the team.", error);
    await logSuperadminActivity({
      superadminId: caller.superadminId,
      action: "team_changed",
      clientId: data.clientId,
      summary: `Changed team "${team.name}"${data.name !== team.name ? ` to "${data.name}"` : ""}${data.managerId !== team.manager_id ? " (new manager)" : ""}`,
      detail: { teamId: team.id, fromManager: team.manager_id, toManager: data.managerId },
    });
    return { ok: true };
  });

export const deleteCompanyTeam = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, clientId: idSchema, teamId: idSchema }).parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireSuperadmin(data.accessToken);
    const team = await loadTeam(data.teamId, data.clientId);
    const { count, error: countError } = await db()
      .from("portfolios")
      .select("id", { count: "exact", head: true })
      .eq("team_id", team.id);
    if (countError) throw new Error("Could not check the team's portfolios");
    if (count) throw new Error(`This team has ${count} portfolio(s), so it can't be deleted`);
    const { error } = await db()
      .from("teams")
      .delete()
      .eq("id", team.id)
      .eq("client_id", data.clientId);
    if (error) throw appError("SX-5231", "Could not delete the team.", error);
    await logSuperadminActivity({
      superadminId: caller.superadminId,
      action: "team_deleted",
      clientId: data.clientId,
      summary: `Deleted team "${team.name}"`,
      detail: { teamId: team.id },
    });
    return { ok: true };
  });
