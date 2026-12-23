// Who the AI may ring during the pilot: SARVAM_PILOT_NUMBERS plus the phones the test
// portfolio's manager added (ai_test_numbers), and the borrowers of a portfolio switched on for real.
import { getSupabaseAdmin } from "../supabase-admin.server";
import { aiIsOn } from "./settings.server";
import { normalisePhone } from "../telephony/guard-rules";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tables newer than generated types
const db = () => getSupabaseAdmin() as any;

export async function aiNumbers(
  clientId: string,
  fromEnv: Set<string>,
  debtorId: string | null = null,
): Promise<Set<string>> {
  const real = await realBorrowerPhone(clientId, debtorId);
  if (real) return new Set([real]);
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

/** A real borrower's own phone, when SamvadX switched AI calls on for their portfolio (a row with
 *  is_test = false). Anything unreadable means no. */
async function realBorrowerPhone(
  clientId: string,
  debtorId: string | null,
): Promise<string | null> {
  if (!debtorId || !(await aiIsOn(clientId))) return null;
  const { data: d } = await db()
    .from("debtors")
    .select("phone_primary, portfolio_id")
    .eq("id", debtorId)
    .eq("client_id", clientId)
    .maybeSingle();
  if (!d?.phone_primary) return null;
  const { data: on } = await db()
    .from("ai_call_portfolios")
    .select("portfolio_id")
    .eq("portfolio_id", d.portfolio_id)
    .eq("client_id", clientId)
    .eq("is_test", false)
    .eq("enabled", true)
    .maybeSingle();
  return on ? normalisePhone(d.phone_primary) : null;
}

/** The open AI test portfolio this manager owns, or null. Nobody else gets the AI Calls page. */
export async function testPortfolio(
  clientId: string,
  managerId: string,
): Promise<{ id: string } | null> {
  if (!(await aiIsOn(clientId))) return null;
  const { data: on, error } = await db()
    .from("ai_call_portfolios")
    .select("portfolio_id")
    .eq("client_id", clientId)
    .eq("is_test", true)
    .eq("enabled", true);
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
