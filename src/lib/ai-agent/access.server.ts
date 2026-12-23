// Which AI portfolios a person may work with: the company's, checked against their own access (RLS).
import { createClient } from "@supabase/supabase-js";
import { getSupabaseAdmin } from "../supabase-admin.server";
import { aiIsOn } from "./settings.server";
import { recordingMarker } from "../telephony/recording-marker";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tables newer than generated types
const db = () => getSupabaseAdmin() as any;

export const asCaller = (token: string) =>
  createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });

/** Portfolios the AI works on that this person can see. `withClosed` (reports) also keeps closed
 *  ones, ones since switched off, and a company whose AI calling has ended. */
export async function aiPortfolios(
  token: string,
  clientId: string,
  withClosed = false,
): Promise<string[]> {
  if (!withClosed && !(await aiIsOn(clientId))) return [];
  let on = db().from("ai_call_portfolios").select("portfolio_id").eq("client_id", clientId);
  if (!withClosed) on = on.eq("enabled", true);
  const { data, error } = await on;
  if (error || !data?.length) return [];
  let q = asCaller(token)
    .from("portfolios")
    .select("id")
    .in(
      "id",
      (data as { portfolio_id: string }[]).map((p) => p.portfolio_id),
    );
  if (!withClosed) q = q.is("closed_at", null);
  const { data: seen } = await q;
  return ((seen ?? []) as { id: string }[]).map((p) => p.id);
}

/** The same portfolios with their names, and which hold made-up test borrowers. */
export async function aiPortfolioNames(
  ids: string[],
): Promise<{ id: string; name: string; isTest: boolean }[]> {
  if (!ids.length) return [];
  const { data, error } = await db()
    .from("ai_call_portfolios")
    .select("portfolio_id, is_test, portfolios(name)")
    .in("portfolio_id", ids);
  if (error) throw new Error("Could not read the AI portfolios.");
  return (data as { portfolio_id: string; is_test: boolean; portfolios: { name: string } | null }[])
    .map((r) => ({
      id: r.portfolio_id,
      name: r.portfolios?.name ?? "Portfolio",
      isTest: r.is_test,
    }))
    .sort((a, b) => Number(a.isTest) - Number(b.isTest) || a.name.localeCompare(b.name));
}

/** The stored recording of each call, by its telephony_calls id. Missing = none stored (yet). */
export async function recordingsOf(
  ledgerIds: (string | null)[],
  clientId: string,
): Promise<Map<string, string>> {
  const ids = ledgerIds.filter((x): x is string => !!x);
  if (!ids.length) return new Map();
  const { data } = await db()
    .from("telephony_calls")
    .select("id")
    .in("id", ids)
    .eq("client_id", clientId)
    .eq("recording_status", "stored");
  return new Map(((data ?? []) as { id: string }[]).map((r) => [r.id, recordingMarker(r.id)]));
}
