// Telling managers and admins about accounts, from the server (2026-12-04).
//
// Missed promises and callbacks used to be sent from browsers: managers were told only when the
// agent opened Call Queue, and admins never (a manager's browser can't see who the admins are).
// Now this server checks every 10 minutes during the day. ptp_escalations has one row per account +
// due date + level + kind, so nothing is sent twice.
import { getSupabaseAdmin } from "./supabase-admin.server";
import {
  caseRecipients,
  missedMessage,
  nextAlert,
  type CompanyPeople,
  type MissedCommitment,
} from "./case-recipients";
import { todayIstKey } from "./date-filter";
import { istDayKey } from "./monthly-trend";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- function newer than generated types
const db = () => getSupabaseAdmin() as any;

export async function companyPeople(clientId: string): Promise<CompanyPeople> {
  const { data, error } = await db()
    .from("agents")
    .select("id, role")
    .eq("client_id", clientId)
    .not("is_active", "is", false)
    .in("role", ["manager", "admin"]);
  if (error) throw error;
  const rows = (data ?? []) as { id: string; role: string }[];
  return {
    managers: new Set(rows.filter((r) => r.role === "manager").map((r) => r.id)),
    admins: rows.filter((r) => r.role === "admin").map((r) => r.id),
  };
}

/** The managers to try for an account (or, with no account, for the agent). */
export async function managerCandidates(
  debtorId: string | null,
  agentId: string,
): Promise<(string | null)[]> {
  const out: (string | null)[] = [];
  if (debtorId) {
    // Two reads: debtors has two links to portfolios, so an embedded read is ambiguous.
    const { data: d, error } = await db()
      .from("debtors")
      .select("portfolio_id")
      .eq("id", debtorId)
      .maybeSingle();
    if (error) throw error;
    if (d?.portfolio_id) {
      const { data: p, error: pErr } = await db()
        .from("portfolios")
        .select("manager_id, teams(manager_id)")
        .eq("id", d.portfolio_id)
        .maybeSingle();
      if (pErr) throw pErr;
      out.push(p?.teams?.manager_id ?? null, p?.manager_id ?? null);
    }
  }
  const { data: teams, error: tErr } = await db()
    .from("team_agents")
    .select("teams(manager_id)")
    .eq("agent_id", agentId);
  if (tErr) throw tErr;
  for (const t of teams ?? []) out.push(t.teams?.manager_id ?? null);
  return out;
}

export async function notify(
  clientId: string,
  to: string[],
  fromName: string,
  message: string,
): Promise<void> {
  if (!to.length) return;
  const { error } = await db()
    .from("notifications")
    .insert(
      to.map((id) => ({
        client_id: clientId,
        to_agent_id: id,
        from_name: fromName,
        message: message.slice(0, 500),
      })),
    );
  if (error) throw error;
}

/** Made-up borrowers of an AI test portfolio: nobody needs telling about their promises. */
async function testBorrowers(ids: string[]): Promise<Set<string>> {
  const { data: pfs } = await db()
    .from("ai_call_portfolios")
    .select("portfolio_id")
    .eq("is_test", true);
  if (!ids.length || !pfs?.length) return new Set();
  const { data } = await db()
    .from("debtors")
    .select("id")
    .in(
      "portfolio_id",
      pfs.map((p: { portfolio_id: string }) => p.portfolio_id),
    )
    .limit(5000);
  return new Set(((data ?? []) as { id: string }[]).map((d) => d.id));
}

const DAYS_BACK = 7;

export async function sendMissedAlerts(): Promise<number> {
  const today = todayIstKey();
  const from = new Date(Date.parse(today) - DAYS_BACK * 86_400_000).toISOString().slice(0, 10);
  const { data, error } = await db().rpc("missed_commitments", { p_from: from, p_today: today });
  if (error) throw error;
  const people = new Map<string, CompanyPeople>();
  let sent = 0;
  const missed = (data ?? []) as MissedCommitment[];
  const tests = await testBorrowers(missed.map((m) => m.debtor_id));
  for (const m of missed) {
    if (tests.has(m.debtor_id)) continue;
    const level = nextAlert(m, today, istDayKey);
    if (!level) continue;
    if (!people.has(m.client_id)) people.set(m.client_id, await companyPeople(m.client_id));
    const co = people.get(m.client_id)!;
    const to =
      level === "admin"
        ? [...co.admins]
        : caseRecipients(co, [
            m.team_manager,
            m.portfolio_manager,
            ...(m.agent_id ? await managerCandidates(null, m.agent_id) : []),
          ]);
    if (!to.length) continue; // nobody to tell yet; tried again next time
    // Recording it first is the claim: a row already there means it was sent.
    const { data: claimed, error: claimErr } = await db()
      .from("ptp_escalations")
      .upsert(
        { debtor_id: m.debtor_id, ptp_date: m.due_date, level, case_type: m.kind },
        { onConflict: "debtor_id,ptp_date,level,case_type", ignoreDuplicates: true },
      )
      .select("id");
    if (claimErr) throw claimErr;
    if (!claimed?.length) continue;
    try {
      await notify(
        m.client_id,
        to,
        m.kind === "ptp" ? "PTP Alert" : "Callback Alert",
        missedMessage(m, level),
      );
      sent++;
    } catch (e) {
      await db().from("ptp_escalations").delete().eq("id", claimed[0].id);
      throw e;
    }
  }
  return sent;
}

const g = globalThis as unknown as { __samvadxCaseAlerts?: ReturnType<typeof setInterval> };

/** Every 10 minutes, 09:00–20:00 IST. Never from a development server, which shares the live data. */
export function startCaseAlerts(): void {
  if (g.__samvadxCaseAlerts || typeof setInterval === "undefined" || import.meta.env?.DEV) return;
  let running = false;
  g.__samvadxCaseAlerts = setInterval(() => {
    const hour = new Date(Date.now() + 5.5 * 3600_000).getUTCHours();
    if (running || hour < 9 || hour >= 20) return;
    running = true;
    void sendMissedAlerts()
      .then((n) => n && console.log(`[case-alerts] ${n} missed-commitment alerts sent`))
      .catch((e) => console.warn("[case-alerts] failed, will retry:", e))
      .finally(() => (running = false));
  }, 600_000);
  g.__samvadxCaseAlerts.unref?.();
}
