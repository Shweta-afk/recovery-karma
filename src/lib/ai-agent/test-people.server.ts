// Who the AI may ring during the pilot: SARVAM_PILOT_NUMBERS plus the phones the pilot company's
// admin added (ai_test_numbers).
import { getSupabaseAdmin } from "../supabase-admin.server";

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

/** The company's open AI test portfolio, or null. */
export async function testPortfolio(clientId: string): Promise<{ id: string } | null> {
  const { data: on, error } = await db()
    .from("ai_call_portfolios")
    .select("portfolio_id")
    .eq("client_id", clientId)
    .eq("is_test", true);
  if (error) throw new Error("Could not read the AI test portfolio.");
  const ids = ((on ?? []) as { portfolio_id: string }[]).map((r) => r.portfolio_id);
  if (!ids.length) return null;
  const { data } = await db()
    .from("portfolios")
    .select("id")
    .in("id", ids)
    .is("closed_at", null)
    .is("deleted_at", null)
    .order("uploaded_at", { ascending: false })
    .limit(1);
  return (data as { id: string }[] | null)?.[0] ?? null;
}
