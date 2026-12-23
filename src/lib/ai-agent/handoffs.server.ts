// After an AI call: the settlement the borrower accepted, the reminder for whoever has the account,
// and giving the account to a person. Rules are pure in handoff-rules.ts.
import { getSupabaseAdmin } from "../supabase-admin.server";
import { companyPeople, managerCandidates, notify } from "../case-alerts.server";
import { caseRecipients } from "../case-recipients";
import { derivedId } from "./queue-rules";
import { HANDOFF_TEXT, suggestAgent, type Candidate, type HandoffReason } from "./handoff-rules";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tables newer than generated types
const db = () => getSupabaseAdmin() as any;

export interface HandoffCall {
  id: string;
  client_id: string;
  debtor_id: string;
  outcome: string | null;
  promise_amount: number | null;
  promise_date: string | null;
  callback_at: string | null;
}

export interface HandoffDebtor {
  name: string;
  loan_reference: string | null;
  portfolio_id: string;
  assigned_agent_id: string | null;
  outstanding_balance: number | null;
  loan_amount: number | null;
}

const rupees = (n: number) => `₹${Number(n).toLocaleString("en-IN")}`;
const WINS = ["promised", "settlement", "paid", "partial_paid"];
const DAYS_30 = 30 * 86_400_000;

/** Puts the AI's promise and call back in this agent's reminders; moves them if someone else had
 *  them. Their ids come from the call, so a repeat can't double them. */
export async function remindAgent(
  call: HandoffCall,
  borrower: string,
  agentId: string,
): Promise<void> {
  const base = {
    client_id: call.client_id,
    agent_id: agentId,
    debtor_id: call.debtor_id,
    // The new agent has not seen it, even if it already popped up for the previous one.
    notified: false,
  };
  const rows: Record<string, unknown>[] = [];
  if (call.outcome === "promised" && call.promise_date)
    rows.push({
      ...base,
      id: call.id,
      kind: "ptp",
      amount: call.promise_amount,
      due_date: call.promise_date,
      due_time: null,
      message: `PTP due — ${borrower} promised the AI ${rupees(call.promise_amount ?? 0)} for ${call.promise_date}`,
    });
  const [date, time] = call.callback_at?.split(" ") ?? [];
  if (date)
    rows.push({
      ...base,
      id: derivedId(call.id, "callback"),
      kind: "callback",
      amount: null,
      due_date: date,
      due_time: time ?? null,
      message: `Callback due — ${borrower} on ${date}${time ? ` at ${time}` : ""} (agreed with the AI)`,
    });
  if (!rows.length) return;
  const { error } = await db().from("reminders").upsert(rows, { onConflict: "id" });
  if (error) throw new Error(`AI call's reminder not saved: ${error.message}`);
}

/** The settlement amount the borrower accepted, for the manager to approve. Nobody's own proposal. */
export async function proposeSettlement(call: HandoffCall, d: HandoffDebtor): Promise<void> {
  if (call.outcome !== "settlement" || !call.promise_amount) return;
  const { data: made, error } = await db()
    .from("settlement_requests")
    .upsert(
      {
        id: derivedId(call.id, "settlement"),
        debtor_id: call.debtor_id,
        ai_call_id: call.id,
        original_amount: Number(d.outstanding_balance ?? d.loan_amount ?? 0),
        proposed_amount: call.promise_amount,
        agent_notes: `Accepted on an AI call. To be paid by ${call.promise_date}.`,
        status: "pending_manager",
      },
      { onConflict: "id", ignoreDuplicates: true },
    )
    .select("id");
  if (error) throw new Error(`AI settlement not saved: ${error.message}`);
  if (!made?.length) return; // a repeated result
  await tellManagers(
    call,
    "Settlement",
    `${d.name} (${d.loan_reference ?? "no loan ID"}) accepted a settlement of ${rupees(call.promise_amount)} on an AI call. Approve or reject it in Payments → Settlements.`,
  );
}

async function tellManagers(call: HandoffCall, from: string, message: string): Promise<void> {
  try {
    const to = caseRecipients(
      await companyPeople(call.client_id),
      await managerCandidates(call.debtor_id, ""),
    );
    await notify(call.client_id, to, from, message);
  } catch (e) {
    console.warn("[ai-handoff] manager not notified:", e);
  }
}

/** The people who may take accounts of this portfolio: its team, or (a portfolio without a team) the
 *  agents on its manager's teams. */
export async function teamFor(portfolioId: string): Promise<{ id: string; name: string }[]> {
  const { data: pf } = await db()
    .from("portfolios")
    .select("team_id, manager_id")
    .eq("id", portfolioId)
    .maybeSingle();
  if (!pf) return [];
  let teamIds: string[] = pf.team_id ? [pf.team_id] : [];
  if (!teamIds.length && pf.manager_id) {
    const { data: teams } = await db().from("teams").select("id").eq("manager_id", pf.manager_id);
    teamIds = ((teams ?? []) as { id: string }[]).map((t) => t.id);
  }
  if (!teamIds.length) return [];
  const { data, error } = await db()
    .from("team_agents")
    .select("agents(id, name, role, is_active)")
    .in("team_id", teamIds);
  if (error) throw new Error(error.message);
  const people = new Map<string, string>();
  for (const { agents: a } of (data ?? []) as {
    agents: { id: string; name: string; role: string; is_active: boolean | null } | null;
  }[])
    if (a && a.role === "agent" && a.is_active !== false) people.set(a.id, a.name);
  return [...people].map(([id, name]) => ({ id, name }));
}

async function candidates(debtorId: string, d: HandoffDebtor): Promise<Candidate[]> {
  const team = await teamFor(d.portfolio_id);
  if (!team.length) return [];
  const since = new Date(Date.now() - DAYS_30).toISOString();
  const count = async (agentId: string, wins: boolean): Promise<number> => {
    let q = db()
      .from("call_logs")
      .select("id", { count: "exact", head: true })
      .eq("agent_id", agentId)
      .gte("created_at", since);
    q = wins ? q.in("outcome", WINS) : q.not("outcome", "in", "(no_answer,voicemail)");
    return (await q).count ?? 0;
  };
  const ids = team.map((a) => a.id);
  const [{ data: spoke }, { data: given }, stats] = await Promise.all([
    db()
      .from("call_logs")
      .select("agent_id")
      .eq("debtor_id", debtorId)
      .in("agent_id", ids)
      .not("outcome", "in", "(no_answer,voicemail)"),
    db()
      .from("ai_handoffs")
      .select("debtor_id, assigned_agent_id, decided_at")
      .eq("status", "assigned")
      .in("assigned_agent_id", ids)
      .gte("decided_at", since)
      .limit(1000),
    Promise.all(ids.map(async (id) => [await count(id, false), await count(id, true)] as const)),
  ]);
  const known = new Set(((spoke ?? []) as { agent_id: string }[]).map((r) => r.agent_id));
  const waiting = await notYetCalled(
    (given ?? []) as { debtor_id: string; assigned_agent_id: string; decided_at: string }[],
  );
  return team.map((a, i) => ({
    ...a,
    owns: d.assigned_agent_id === a.id,
    spokeBefore: known.has(a.id),
    waiting: waiting.get(a.id) ?? 0,
    contacts: stats[i][0],
    wins: stats[i][1],
  }));
}

/** Per agent, the accounts given to them that they have not called since. */
async function notYetCalled(
  given: { debtor_id: string; assigned_agent_id: string; decided_at: string }[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const last = new Map<string, string>();
  const ids = [...new Set(given.map((g) => g.debtor_id))];
  for (let i = 0; i < ids.length; i += 100) {
    const { data } = await db()
      .from("call_logs")
      .select("debtor_id, agent_id, created_at")
      .in("debtor_id", ids.slice(i, i + 100))
      .not("agent_id", "is", null)
      .order("created_at", { ascending: true })
      .limit(1000);
    for (const c of (data ?? []) as { debtor_id: string; agent_id: string; created_at: string }[])
      last.set(`${c.debtor_id}:${c.agent_id}`, c.created_at);
  }
  for (const g of given) {
    const called = last.get(`${g.debtor_id}:${g.assigned_agent_id}`);
    if (!called || Date.parse(called) < Date.parse(g.decided_at))
      out.set(g.assigned_agent_id, (out.get(g.assigned_agent_id) ?? 0) + 1);
  }
  return out;
}

/** Puts the account on the "Give to an agent" list with a suggestion, or (automatic) gives it. */
export async function openHandoff(
  call: HandoffCall,
  d: HandoffDebtor,
  reason: HandoffReason,
): Promise<void> {
  const { data: before } = await db()
    .from("ai_handoffs")
    .select("id")
    .eq("ai_call_id", call.id)
    .maybeSingle();
  if (before) return; // a repeated result
  const pick = suggestAgent(await candidates(call.debtor_id, d));
  const row = {
    ai_call_id: call.id,
    reason,
    suggested_agent_id: pick?.id ?? null,
    suggested_why: pick?.why ?? null,
    created_at: new Date().toISOString(),
  };
  // Still on the list from an earlier AI call: the newest call is what matters.
  const { data: moved, error: moveError } = await db()
    .from("ai_handoffs")
    .update(row)
    .eq("debtor_id", call.debtor_id)
    .eq("status", "open")
    .select("id");
  if (moveError) throw new Error(`AI hand-over not saved: ${moveError.message}`);
  let id = moved?.[0]?.id as string | undefined;
  if (!id) {
    const { data, error } = await db()
      .from("ai_handoffs")
      .insert({
        ...row,
        client_id: call.client_id,
        portfolio_id: d.portfolio_id,
        debtor_id: call.debtor_id,
      })
      .select("id")
      .single();
    if (error) throw new Error(`AI hand-over not saved: ${error.message}`);
    id = data.id as string;
  }
  const { data: pf } = await db()
    .from("ai_call_portfolios")
    .select("auto_assign")
    .eq("portfolio_id", d.portfolio_id)
    .maybeSingle();
  if (pf?.auto_assign && pick) await giveToAgent(id, pick.id, null);
  else if (reason !== "settlement" || call.outcome !== "settlement")
    await tellManagers(
      call,
      "AI Calls",
      `${d.name}, from an AI call: ${HANDOFF_TEXT[reason]}. Choose an agent in Call Queue, AI Queue.`,
    );
}

/** Gives the account to this agent: assigned, their reminders set, and told why. */
export async function giveToAgent(
  handoffId: string,
  agentId: string,
  by: string | null,
): Promise<void> {
  const { data: h } = await db()
    .from("ai_handoffs")
    .select("id, client_id, portfolio_id, debtor_id, ai_call_id, reason")
    .eq("id", handoffId)
    .maybeSingle();
  if (!h) throw new Error("This account is no longer on the list.");
  if (!(await teamFor(h.portfolio_id)).some((a) => a.id === agentId))
    throw new Error("This agent isn't on the team for this portfolio.");
  // The claim: two people pressing at once give it once.
  const { data: claimed, error } = await db()
    .from("ai_handoffs")
    .update({
      status: "assigned",
      assigned_agent_id: agentId,
      decided_by: by,
      decided_at: new Date().toISOString(),
    })
    .eq("id", h.id)
    .eq("status", "open")
    .select("id");
  if (error) throw new Error("Could not give this account. Please try again.");
  if (!claimed?.length) throw new Error("This account was already given to someone.");
  const { data: d, error: assignError } = await db()
    .from("debtors")
    .update({ assigned_agent_id: agentId })
    .eq("id", h.debtor_id)
    .eq("client_id", h.client_id)
    .select("name, loan_reference");
  if (assignError || !d?.length) {
    await db()
      .from("ai_handoffs")
      .update({ status: "open", assigned_agent_id: null, decided_by: null, decided_at: null })
      .eq("id", h.id);
    throw new Error("Could not give this account. Please try again.");
  }
  // The account has moved; a failure below must not look like it hasn't.
  try {
    const { data: call } = await db()
      .from("ai_calls")
      .select("id, client_id, debtor_id, outcome, promise_amount, promise_date, callback_at")
      .eq("id", h.ai_call_id)
      .maybeSingle();
    if (call) await remindAgent(call as HandoffCall, d[0].name, agentId);
    const when = call?.callback_at ? ` Call back agreed for ${call.callback_at}.` : "";
    await notify(
      h.client_id,
      [agentId],
      "AI Calls",
      `${d[0].name} (${d[0].loan_reference ?? "no loan ID"}) is now your account. From an AI call: ${HANDOFF_TEXT[h.reason as HandoffReason]}.${when} Open the borrower's AI tab to read the conversation first.`,
    );
  } catch (e) {
    console.warn("[ai-handoff] account given, agent not reminded:", e);
  }
}
