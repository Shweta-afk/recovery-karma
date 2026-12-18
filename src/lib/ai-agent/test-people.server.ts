// Who the AI may ring during the pilot: SARVAM_PILOT_NUMBERS plus the phones the test
// portfolio's manager added (ai_test_numbers).
import { getSupabaseAdmin } from "../supabase-admin.server";
import { AI_PILOT_COMPANY_IDS } from "./pilot";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tables newer than generated types
const db = () => getSupabaseAdmin() as any;

export async function aiNumbers(clientId: string, fromEnv: Set<string>): Promise<Set<string>> {
  const { data, error } = await db()
    .from("ai_test_numbers")
    .select("phone")
    .eq("client_id", clientId)
    .limit(1000);
  if (error) {
    // Unreadable list: only the numbers set on the server, never more.
    console.warn(`[ai-call] test numbers unreadable: ${error.message}`);
    return fromEnv;
  }
  return new Set([...fromEnv, ...((data ?? []) as { phone: string }[]).map((r) => r.phone)]);
}

/** The open AI test portfolio this manager owns, or null. Nobody else gets the AI Calls page. */
export async function testPortfolio(
  clientId: string,
  managerId: string,
): Promise<{ id: string } | null> {
  if (!AI_PILOT_COMPANY_IDS.has(clientId)) return null;
  const { data: on, error } = await db()
    .from("ai_call_portfolios")
    .select("portfolio_id")
    .eq("client_id", clientId)
    .eq("is_test", true);
  if (error) throw new Error("Could not read the AI test portfolio.");
  const ids = ((on ?? []) as { portfolio_id: string }[]).map((r) => r.portfolio_id);
  if (!ids.length) return null;
  const { data, error: pfError } = await db()
    .from("portfolios")
    .select("id")
    .in("id", ids)
    .eq("client_id", clientId)
    .eq("manager_id", managerId)
    .is("closed_at", null)
    .is("deleted_at", null)
    .order("uploaded_at", { ascending: false })
    .limit(1);
  if (pfError) throw new Error("Could not read the AI test portfolio.");
  return (data as { id: string }[] | null)?.[0] ?? null;
}

/** For the menu: never an error, so a failed check only hides the link. */
export async function managesAiCalls(c: {
  clientId: string;
  agentId: string | null;
  role: string;
}): Promise<boolean> {
  if (c.role !== "manager" || !c.agentId) return false;
  return !!(await testPortfolio(c.clientId, c.agentId).catch(() => null));
}
