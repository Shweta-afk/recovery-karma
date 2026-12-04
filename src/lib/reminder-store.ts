// Agent reminder store — backs PTP / callback follow-up reminders. Backed by Supabase's
// `reminders` table, joined against debtors at read time for display fields.

import { supabase, getMyAgentRow } from "./supabase";
import { isOpenPromise, isUuid, type DispositionRecord } from "./disposition-store";
import { fetchDebtorsByIds } from "./debtors-fetch";
import { formatINR } from "./mock-debtors";

/** Starts the message of a follow-up someone set by hand; the rest is their note. */
export const FOLLOW_UP = "Follow-up: ";

export type ReminderKind = "ptp" | "callback";

export interface Reminder {
  id: string;
  agentId: string; // email
  debtorId: string;
  debtorName: string;
  phone: string;
  kind: ReminderKind;
  amount?: number;
  dueDate: string; // ISO date (yyyy-mm-dd)
  dueTime?: string; // HH:mm (callbacks)
  message: string; // agent-facing reminder text
  createdAt: string; // ISO timestamp
  notified?: boolean;
}

const KEY = "recoveryai_reminders_cache";

export function getReminders(): Reminder[] {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Reminder[]) : [];
  } catch {
    return [];
  }
}

export async function refreshReminders(): Promise<void> {
  const [{ data: rows, error }, { data: agentRows }] = await Promise.all([
    supabase
      .from("reminders")
      .select(
        "id, agent_id, debtor_id, kind, amount, due_date, due_time, message, notified, created_at",
      ),
    supabase.from("agents").select("id, email"),
  ]);
  if (error || !rows || !agentRows) return;
  // Debtors fetched by id (fetchDebtorsByIds), not `select ... from debtors`: that unpaged read
  // returned only the first 1,000 debtors, so for a larger company a row on any other debtor
  // showed no name, and it downloaded 1,000 debtors to label a handful of rows (2026-10-18).
  const { data: debtorRows, error: dErr } = await fetchDebtorsByIds(
    rows.map((r) => r.debtor_id).filter((id): id is string => !!id),
  );
  if (dErr) return;

  const debtorById = new Map(debtorRows.map((d) => [d.id, d]));
  const emailById = new Map(agentRows.map((a) => [a.id, a.email]));

  const reminders: Reminder[] = rows.map((r) => {
    const debtor = debtorById.get(r.debtor_id ?? "");
    return {
      id: r.id,
      agentId: emailById.get(r.agent_id ?? "") ?? "",
      debtorId: r.debtor_id ?? "",
      debtorName: debtor?.name ?? "",
      phone: debtor?.phone_primary ?? "",
      kind: r.kind as ReminderKind,
      amount: r.amount != null ? Number(r.amount) : undefined,
      dueDate: r.due_date,
      dueTime: r.due_time ?? undefined,
      message: r.message ?? "",
      createdAt: r.created_at ?? "",
      notified: r.notified ?? false,
    };
  });

  localStorage.setItem(KEY, JSON.stringify(reminders));
  window.dispatchEvent(new CustomEvent("reminders-updated"));
}

/** The reminder a call's outcome needs: a promise (or the balance of a part payment), or a callback.
 *  It has the call's own id, so saving the same call again can't add a second one. */
export function reminderFor(d: DispositionRecord): Reminder | null {
  const ptp = isOpenPromise(d);
  const dueDate = ptp ? d.ptpDate : d.outcome === "callback" ? d.callbackDate : undefined;
  if (!dueDate) return null;
  const dueTime = (ptp ? d.ptpTime : d.callbackTime) || undefined;
  const at = dueTime ? ` at ${dueTime}` : "";
  return {
    id: d.id,
    agentId: d.agentId,
    debtorId: d.debtorId,
    debtorName: d.debtorName,
    phone: d.phone,
    kind: ptp ? "ptp" : "callback",
    amount: ptp ? d.ptpAmount : undefined,
    dueDate,
    dueTime,
    message: ptp
      ? `PTP due — ${d.debtorName} promised ${d.ptpAmount ? formatINR(d.ptpAmount) : ""} for ${dueDate}${at}`
      : `Callback due — ${d.debtorName} on ${dueDate}${at}`,
    createdAt: d.time,
  };
}

export async function saveReminder(r: Reminder): Promise<void> {
  const { data: agentRows } = await supabase.from("agents").select("id, email");
  const idByEmail = new Map((agentRows ?? []).map((a) => [a.email, a.id]));
  const agentUuid = idByEmail.get(r.agentId);
  if (!agentUuid) throw new Error(`No agent account found for ${r.agentId}`);

  const me = await getMyAgentRow();
  // reminders.debtor_id is a UUID FK. Manual Dial invents an id like
  // `manual-1785496287078` for a number with no debtor row — passed straight through, that
  // is rejected as an invalid UUID before RLS even runs (same bug already fixed for
  // call_logs; this path was missed). A reminder just needs somewhere to send the follow-up,
  // so drop the FK for an ad-hoc call rather than losing the reminder entirely.
  const { error } = await supabase.from("reminders").insert({
    id: r.id,
    client_id: me?.client_id,
    agent_id: agentUuid,
    debtor_id: isUuid(r.debtorId) ? r.debtorId : null,
    kind: r.kind,
    amount: r.amount ?? null,
    due_date: r.dueDate,
    due_time: r.dueTime ?? null,
    message: r.message,
  });
  // 23505: already saved by an earlier try.
  if (error && error.code !== "23505") throw error;
  await refreshReminders();
}

export function getAgentReminders(agentId: string): Reminder[] {
  return getReminders().filter((r) => r.agentId === agentId);
}

/** Reminders for this agent that are due and not yet shown. A reminder from an earlier day is
 *  due at once; today's is due at its time (HH:mm IST) — or at the start of the day if it has
 *  none. Before 2026-12-01 a callback was "due" the moment its DATE arrived, so a 2:50 pm callback
 *  popped up (for 7 s) whenever the agent opened Call Queue that morning, and never again. */
export function getDueReminders(agentId: string, todayISO: string, nowHHMM = "23:59"): Reminder[] {
  return getReminders().filter(
    (r) => r.agentId === agentId && !r.notified && isReminderDue(r, todayISO, nowHHMM),
  );
}

export function isReminderDue(
  r: Pick<Reminder, "dueDate" | "dueTime">,
  todayISO: string,
  nowHHMM: string,
): boolean {
  if (!r.dueDate) return false;
  if (r.dueDate < todayISO) return true;
  if (r.dueDate > todayISO) return false;
  return !r.dueTime || r.dueTime.slice(0, 5) <= nowHHMM;
}

export async function markReminderNotified(id: string): Promise<void> {
  const { error } = await supabase.from("reminders").update({ notified: true }).eq("id", id);
  if (error) throw error;
  await refreshReminders();
}
