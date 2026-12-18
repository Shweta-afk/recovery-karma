// Settlement proposals and escalations (2026-12-04): what an agent raises on an account, with the
// account's manager told at once. Until then the Settlement button only showed a message, nothing
// ever wrote settlement_requests, and an escalation notified nobody.
import { createClient } from "@supabase/supabase-js";
import { createServerFn } from "@tanstack/react-start";
import { amountSchema, idSchema, isoDateSchema, shortText, tokenSchema, z } from "./schemas";
import { getSupabaseAdmin, verifyCaller } from "./supabase-admin.server";
import { enforceRateLimit } from "./rate-limit.server";
import { caseRecipients } from "./case-recipients";
import { companyPeople, managerCandidates, notify } from "./case-alerts.server";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = () => getSupabaseAdmin() as any;

const asCaller = (token: string) =>
  createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });

async function requireCaller(token: string) {
  const caller = await verifyCaller(token);
  if (!caller?.agentId) throw new Error("Not authenticated");
  enforceRateLimit(`case-actions:${caller.authUserId}`, 60, 60_000);
  const { data } = await db().from("agents").select("name").eq("id", caller.agentId).maybeSingle();
  return { ...caller, agentId: caller.agentId, name: (data?.name as string | null) || "An agent" };
}

/** The borrower, only if the caller can see them. */
async function visibleDebtor(token: string, id: string) {
  const { data, error } = await asCaller(token)
    .from("debtors")
    .select("id, name, loan_reference, loan_amount, outstanding_balance")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("This borrower is not one of your accounts");
  return data as {
    id: string;
    name: string;
    loan_reference: string | null;
    loan_amount: number | null;
    outstanding_balance: number | null;
  };
}

async function tellManager(
  caller: { clientId: string; agentId: string },
  debtorId: string | null,
  fromName: string,
  message: string,
): Promise<number> {
  const to = caseRecipients(
    await companyPeople(caller.clientId),
    await managerCandidates(debtorId, caller.agentId),
    caller.agentId,
  );
  await notify(caller.clientId, to, fromName, message);
  return to.length;
}

const rupees = (n: number) => `₹${Number(n).toLocaleString("en-IN")}`;

/** `id` comes from the browser so a retried save can't propose the same settlement twice. */
export const requestSettlement = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        id: idSchema,
        debtorId: idSchema,
        amount: amountSchema,
        payBy: isoDateSchema.optional(),
        notes: z.string().trim().max(1000).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireCaller(data.accessToken);
    const debtor = await visibleDebtor(data.accessToken, data.debtorId);
    const owed = Number(debtor.outstanding_balance ?? debtor.loan_amount ?? 0);
    if (owed > 0 && data.amount > owed) {
      throw new Error(`The settlement can't be more than the ${rupees(owed)} owed`);
    }
    const { error } = await db()
      .from("settlement_requests")
      .insert({
        id: data.id,
        debtor_id: debtor.id,
        requested_by: caller.agentId,
        original_amount: owed,
        proposed_amount: data.amount,
        agent_notes: [data.payBy ? `To be paid by ${data.payBy}` : "", data.notes ?? ""]
          .filter(Boolean)
          .join(" — "),
        status: "pending_manager",
      });
    if (error?.code === "23505") return { ok: true };
    if (error) throw error;
    await tellManager(
      caller,
      debtor.id,
      "Settlement",
      `${caller.name} proposes settling ${debtor.name} (${debtor.loan_reference ?? "no loan ID"}) for ${rupees(data.amount)} of ${rupees(owed)}. Approve or reject it in Payments → Settlements.`,
    ).catch((e) => console.warn("[settlement] saved, manager not notified:", e));
    return { ok: true };
  });

export const decideSettlement = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, id: idSchema, approve: z.boolean() }).parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireCaller(data.accessToken);
    if (caller.role !== "manager" && caller.role !== "admin") throw new Error("Not allowed");
    // Read and written as the caller: RLS limits a manager to their own team's proposals.
    const sb = asCaller(data.accessToken);
    const { data: row, error: readErr } = await sb
      .from("settlement_requests")
      .select("id, debtor_id, requested_by, proposed_amount, ai_call_id")
      .eq("id", data.id)
      .maybeSingle();
    if (readErr) throw readErr;
    if (!row) throw new Error("This settlement is not one of your team's");
    if (caller.role === "manager" && row.requested_by === caller.agentId) {
      throw new Error("You proposed this settlement — an admin has to decide it");
    }
    const { data: changed, error } = await sb
      .from("settlement_requests")
      .update({ status: data.approve ? "approved" : "rejected", approved_by: caller.agentId })
      .eq("id", data.id)
      .eq("status", "pending_manager")
      .select("id");
    if (error) throw error;
    if (!changed?.length) throw new Error("This settlement was already decided");
    const { data: debtor } = await db()
      .from("debtors")
      .select("name, assigned_agent_id")
      .eq("id", row.debtor_id)
      .maybeSingle();
    // An AI call's proposal has no proposer: whoever has the account now tells the borrower.
    const tell = (row.requested_by ?? (row.ai_call_id ? debtor?.assigned_agent_id : null)) as
      string | null;
    if (tell && tell !== caller.agentId) {
      await notify(
        caller.clientId,
        [tell],
        "Settlement",
        `${caller.name} ${data.approve ? "approved" : "rejected"} the ${rupees(row.proposed_amount as number)} settlement for ${debtor?.name ?? "a borrower"}.`,
      ).catch((e) => console.warn("[settlement] decided, requester not notified:", e));
    }
    return { ok: true };
  });

export const escalateToManager = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        /** Absent for a dialled number with no account behind it. */
        debtorId: idSchema.optional(),
        contact: shortText(120),
        reason: shortText(120),
        priority: z.enum(["normal", "urgent", "critical"]),
        notes: z.string().trim().max(2000),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireCaller(data.accessToken);
    const debtor = data.debtorId ? await visibleDebtor(data.accessToken, data.debtorId) : null;
    // With no account there is nothing to list in the manager's queue, so the message carries it.
    let savedId: string | null = null;
    if (debtor) {
      const { data: saved, error } = await db()
        .from("escalations")
        .insert({
          client_id: caller.clientId,
          debtor_id: debtor.id,
          reason: data.reason,
          priority: data.priority,
          notes: data.notes,
          agent_id: caller.agentId,
        })
        .select("id")
        .single();
      if (error) throw error;
      savedId = saved.id;
    }
    const urgent = data.priority === "normal" ? "" : `${data.priority.toUpperCase()}: `;
    const who = debtor ? `${debtor.name} (${debtor.loan_reference ?? "no loan ID"})` : data.contact;
    try {
      const told = await tellManager(
        caller,
        debtor?.id ?? null,
        "Escalation",
        `${urgent}${caller.name} escalated ${who} — ${data.reason}.${data.notes ? ` ${data.notes}` : ""}`,
      );
      if (!told) throw new Error("There is no active manager or admin to escalate to");
    } catch (e) {
      // Not half-sent: the agent sees the error and can press Send again without a duplicate.
      if (savedId) await db().from("escalations").delete().eq("id", savedId);
      throw e;
    }
    return { ok: true };
  });
