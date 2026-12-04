// Incoming calls list (Admin / Manager → Incoming Calls, 2026-12-02): every call borrowers made to
// the company's numbers, answered or missed, who took it and whether a missed one was called
// back. Reads the server-only call ledger (telephony_calls) with the service role after
// verifyCaller, scoped to the caller's company. Admins see every call; a manager sees calls on
// borrowers they can see (checked AS the caller, so RLS decides), calls that rang an agent on a
// team they manage, and calls from unknown numbers (as on the Missed calls card).
// Rules in telephony/incoming-calls.ts.
import { createServerFn } from "@tanstack/react-start";
import { createClient } from "@supabase/supabase-js";
import { z, tokenSchema } from "./schemas";
import { getSupabaseAdmin, verifyCaller } from "./supabase-admin.server";
import { normalisePhone } from "./telephony/guard-rules";
import {
  buildIncomingCalls,
  isOutboundAnswered,
  type OutboundTry,
  type IncomingCall,
  type InboundLedgerRow,
} from "./telephony/incoming-calls";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- ledger columns newer than generated types
const db = () => getSupabaseAdmin() as any;

function asCaller(accessToken: string) {
  const url = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  if (!url || !anonKey) throw new Error("This is not available right now.");
  return createClient(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped read client
  }) as any;
}

const daySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const MAX_ROWS = 5000;
const istStart = (day: string) => new Date(`${day}T00:00:00+05:30`).toISOString();
const istEndExclusive = (day: string) =>
  new Date(Date.parse(`${day}T00:00:00+05:30`) + 86_400_000).toISOString();

type LedgerRow = {
  id: string;
  remote_phone: string | null;
  started_at: string;
  ended_at: string | null;
  answered_at: string | null;
  status: string | null;
  duration_seconds: number | null;
  did_number: string | null;
  agent_id: string | null;
  debtor_id: string | null;
  callback_done_at: string | null;
  agents: { name: string } | null;
};

export const listIncomingCalls = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, from: daySchema, to: daySchema }).parse(d),
  )
  .handler(async ({ data }): Promise<{ calls: IncomingCall[]; truncated: boolean }> => {
    const c = await verifyCaller(data.accessToken);
    if (!c) throw new Error("Not authenticated");
    if (c.role !== "admin" && c.role !== "manager")
      throw new Error("Only admins and managers can see incoming calls");
    const [from, to] = data.from <= data.to ? [data.from, data.to] : [data.to, data.from];

    const { data: rows, error } = await db()
      .from("telephony_calls")
      .select(
        "id, remote_phone, started_at, ended_at, answered_at, status, duration_seconds, did_number, agent_id, debtor_id, callback_done_at, agents:agent_id(name)",
      )
      .eq("client_id", c.clientId)
      .eq("direction", "inbound")
      .gte("started_at", istStart(from))
      .lt("started_at", istEndExclusive(to))
      .order("started_at", { ascending: false })
      .limit(MAX_ROWS);
    if (error) throw new Error(error.message);
    let ledger = (rows ?? []) as LedgerRow[];

    // Borrowers on those calls — read AS the caller, so a manager gets only those RLS shows them.
    const debtorIds = [...new Set(ledger.map((r) => r.debtor_id).filter(Boolean))] as string[];
    const debtors = new Map<string, { name: string; loanReference: string | null }>();
    for (let i = 0; i < debtorIds.length; i += 200) {
      const { data: ds } = await asCaller(data.accessToken)
        .from("debtors")
        .select("id, name, loan_reference")
        .in("id", debtorIds.slice(i, i + 200));
      for (const d of (ds ?? []) as Array<{
        id: string;
        name: string;
        loan_reference: string | null;
      }>)
        debtors.set(d.id, { name: d.name, loanReference: d.loan_reference });
    }

    if (c.role === "manager") {
      const { data: teams } = await db()
        .from("teams")
        .select("id, team_agents(agent_id)")
        .eq("client_id", c.clientId)
        .eq("manager_id", c.agentId);
      const mine = new Set<string>([c.agentId ?? ""]);
      for (const t of (teams ?? []) as Array<{ team_agents: Array<{ agent_id: string }> }>)
        for (const ta of t.team_agents ?? []) mine.add(ta.agent_id);
      ledger = ledger.filter((r) =>
        r.debtor_id
          ? debtors.has(r.debtor_id) || (r.agent_id != null && mine.has(r.agent_id))
          : r.agent_id == null || mine.has(r.agent_id),
      );
    }

    // Outbound calls to those numbers after the earliest incoming one. Only one that got through
    // counts as "called back"; unanswered ones are shown as tries.
    const phones = [
      ...new Set(
        ledger.map((r) => normalisePhone(r.remote_phone ?? "")).filter((p) => p.length === 10),
      ),
    ];
    const earliest = ledger.length ? ledger[ledger.length - 1].started_at : null;
    const outbound: OutboundTry[] = [];
    for (let i = 0; earliest && i < phones.length; i += 100) {
      const ors = phones
        .slice(i, i + 100)
        .map((p) => `remote_phone.like.%${p}`)
        .join(",");
      const { data: out } = await db()
        .from("telephony_calls")
        .select("remote_phone, started_at, status, answered_at")
        .eq("client_id", c.clientId)
        .eq("direction", "outbound")
        .gte("started_at", earliest)
        .or(ors)
        .order("started_at", { ascending: true })
        .limit(5000);
      for (const o of (out ?? []) as Array<{
        remote_phone: string;
        started_at: string;
        status: string | null;
        answered_at: string | null;
      }>)
        outbound.push({
          phone: o.remote_phone,
          startedAt: o.started_at,
          answered: isOutboundAnswered({ status: o.status, answeredAt: o.answered_at }),
        });
    }

    const input: InboundLedgerRow[] = ledger.map((r) => ({
      id: r.id,
      phone: r.remote_phone ?? "",
      startedAt: r.started_at,
      endedAt: r.ended_at,
      answeredAt: r.answered_at,
      status: r.status,
      durationSeconds: r.duration_seconds,
      didNumber: r.did_number,
      agentId: r.agent_id,
      agentName: r.agents?.name ?? null,
      // A borrower the caller can't see stays unnamed.
      debtorId: r.debtor_id && debtors.has(r.debtor_id) ? r.debtor_id : null,
      callbackDoneAt: r.callback_done_at,
    }));
    return {
      calls: buildIncomingCalls(input, outbound, debtors),
      truncated: (rows ?? []).length >= MAX_ROWS,
    };
  });
