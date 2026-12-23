// Who may change a portfolio's own settings (calling numbers, AI calls): an admin of its company, or
// the manager who owns it (manager_id) or manages its team.
import { getSupabaseAdmin, type VerifiedCaller } from "./supabase-admin.server";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tables newer than generated types
const db = () => getSupabaseAdmin() as any;

export interface OwnedPortfolio {
  id: string;
  client_id: string;
  manager_id: string | null;
  team_id: string | null;
  name: string;
  closed_at: string | null;
  deleted_at: string | null;
  end_date: string | null;
}

/** `what` finishes "Only a manager or admin can change …". */
export async function requirePortfolioOwner(
  caller: VerifiedCaller,
  portfolioId: string,
  what: string,
): Promise<OwnedPortfolio> {
  if (caller.role !== "admin" && caller.role !== "manager")
    throw new Error(`Only a manager or admin can change ${what}.`);
  const { data } = await db()
    .from("portfolios")
    .select("id, client_id, manager_id, team_id, name, closed_at, deleted_at, end_date")
    .eq("id", portfolioId)
    .maybeSingle();
  const portfolio = data as OwnedPortfolio | null;
  if (!portfolio || portfolio.client_id !== caller.clientId) throw new Error("Portfolio not found");
  if (caller.role === "admin") return portfolio;
  if (portfolio.manager_id && portfolio.manager_id === caller.agentId) return portfolio;
  if (portfolio.team_id && caller.agentId) {
    const { data: team } = await db()
      .from("teams")
      .select("id")
      .eq("id", portfolio.team_id)
      .eq("manager_id", caller.agentId)
      .maybeSingle();
    if (team) return portfolio;
  }
  throw new Error(`You can only change ${what} for your own portfolios.`);
}
