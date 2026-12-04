// Who is told about an account: its manager, or the admins when there is no manager to tell
// (nobody on it, the manager has left, or the manager is the one who did it). Pure.

export interface CompanyPeople {
  /** Active managers and admins only. */
  managers: ReadonlySet<string>;
  admins: readonly string[];
}

export function caseRecipients(
  people: CompanyPeople,
  /** In order of preference: the portfolio's team manager, the portfolio's own, the agent's. */
  candidates: ReadonlyArray<string | null | undefined>,
  from?: string | null,
): string[] {
  const manager = candidates.find((id): id is string => !!id && people.managers.has(id));
  if (manager && manager !== from) return [manager];
  return people.admins.filter((id) => id !== from);
}

export interface MissedCommitment {
  client_id: string;
  debtor_id: string;
  borrower: string | null;
  agent_id: string | null;
  agent_name: string | null;
  team_manager: string | null;
  portfolio_manager: string | null;
  kind: "ptp" | "callback";
  due_date: string;
  amount: number | string | null;
  manager_alerted_at: string | null;
  admin_alerted: boolean;
}

/** The alert this commitment needs now: its manager once it is missed, every admin from the next
 *  day if it is still open. */
export function nextAlert(
  m: Pick<MissedCommitment, "manager_alerted_at" | "admin_alerted">,
  today: string,
  dayOf: (iso: string) => string,
): "manager" | "admin" | null {
  if (!m.manager_alerted_at) return "manager";
  if (!m.admin_alerted && dayOf(m.manager_alerted_at) < today) return "admin";
  return null;
}

export function missedMessage(m: MissedCommitment, level: "manager" | "admin"): string {
  const who = m.borrower || "A borrower";
  const agent = m.agent_name ? ` (agent: ${m.agent_name})` : "";
  const rupees = m.amount ? ` ₹${Number(m.amount).toLocaleString("en-IN")}` : "";
  const what =
    m.kind === "ptp"
      ? `Missed promise: ${who} promised${rupees} by ${m.due_date}`
      : `Missed callback: ${who} was due a call back on ${m.due_date}`;
  const then = level === "admin" ? "The manager was told and it is still open." : "Still open.";
  return `${what}${agent}. ${then}`;
}
