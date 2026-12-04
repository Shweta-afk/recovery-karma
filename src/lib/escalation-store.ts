// Persisted escalations — an agent escalates a debtor to their manager, who works it in
// their own "My Queue". Backed by Supabase's `escalations` table, joined against debtors/
// portfolios/agents at read time for display fields (no denormalized snapshot to keep in sync).

import { supabase } from "./supabase";
import { getAccessToken } from "./access-token";
import { escalateToManager } from "./case-actions.server";
import { isUuid } from "./disposition-store";
import type { QueueStatus } from "./call-queue/types";

export type EscalationPriority = "normal" | "urgent" | "critical";

// Mirrors the fields on QueueDebtor (dashboard.call-queue.tsx) so the manager's "My Queue"
// can reconstruct a full call target from a persisted escalation, without the lib layer
// importing a type from a route file. `language`/`queueStatus`/`scheduledAt`/`ptpAmount` are
// queue-position concepts, not debtor-intrinsic data, so they aren't persisted — they're
// given sensible defaults for an escalated debtor entering the manager's queue.
export interface EscalationDebtorSnapshot {
  id: string;
  name: string;
  phone: string;
  altPhone?: string;
  loanAmount: number;
  dpd: number;
  aiScore: number;
  scoreReason: string;
  lastContacted: string | null;
  portfolio: string;
  language: string;
  queueStatus: QueueStatus;
  scheduledAt: string;
  ptpAmount?: number;
}

export interface Escalation {
  id: string;
  debtor: EscalationDebtorSnapshot;
  reason: string;
  priority: EscalationPriority;
  notes: string;
  agentId: string; // email
  agentName: string;
  createdAt: string; // ISO
  resolved: boolean;
}

const KEY = "recoveryai_escalations_cache";

export function getEscalations(): Escalation[] {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Escalation[]) : [];
  } catch {
    return [];
  }
}

export function getOpenEscalations(): Escalation[] {
  return getEscalations()
    .filter((e) => !e.resolved)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

/**
 * Open escalations raised by a specific set of agents — a manager's own team.
 *
 * getOpenEscalations() returns every escalation the caller can read, which meant every manager
 * saw every other manager's team's escalations in My Queue and in the tab badge. An escalation
 * is a request for *that agent's* manager to step in; another team's manager acting on it is
 * both noise and a privacy leak across teams.
 *
 * `agentIds` are emails, matching Escalation.agentId and AgentRef.id. Pass undefined for an
 * admin, who is deliberately org-wide.
 *
 * NOTE: this is a UI scope, not a security boundary. The rows still reach the browser because
 * the `escalations` table's own RLS policy is client-wide — see
 * scripts/debug/escalations-rls-check.sql for tightening that at the database, which is what
 * actually stops one manager reading another team's data.
 */
export function getOpenEscalationsForAgents(agentIds: string[] | undefined): Escalation[] {
  const open = getOpenEscalations();
  if (!agentIds) return open;
  const allowed = new Set(agentIds);
  return open.filter((e) => allowed.has(e.agentId));
}

export async function refreshEscalations(): Promise<void> {
  const [{ data: rows, error }, { data: agentRows }] = await Promise.all([
    supabase
      .from("escalations")
      .select("id, debtor_id, reason, priority, notes, agent_id, resolved, created_at"),
    supabase.from("agents").select("id, email, name"),
  ]);
  if (error || !rows || !agentRows) return;

  // Only the debtors (and their portfolios) these escalations point at. This used to read the
  // whole debtors table on every refresh — capped by PostgREST at 1,000 rows, so an escalation
  // on any account past the first 1,000 showed a blank name and ₹0 — to label what was, on
  // 2026-09-23, a single escalation (growth plan #3).
  const debtorIds = [...new Set(rows.map((e) => e.debtor_id).filter((x): x is string => !!x))];
  const { data: debtorRows, error: dErr } = debtorIds.length
    ? await supabase
        .from("debtors")
        .select(
          "id, name, phone_primary, phone_alternate, loan_amount, dpd, ai_score, ai_score_reason, last_contacted_at, portfolio_id",
        )
        .in("id", debtorIds)
    : { data: [], error: null };
  if (dErr || !debtorRows) return;
  const portfolioIds = [
    ...new Set(debtorRows.map((d) => d.portfolio_id).filter((x): x is string => !!x)),
  ];
  const { data: portfolioRows, error: pErr } = portfolioIds.length
    ? await supabase.from("portfolios").select("id, name").in("id", portfolioIds)
    : { data: [], error: null };
  if (pErr || !portfolioRows) return;

  const debtorById = new Map(debtorRows.map((d) => [d.id, d]));
  const portfolioById = new Map(portfolioRows.map((p) => [p.id, p]));
  const agentById = new Map(agentRows.map((a) => [a.id, a]));

  const escalations: Escalation[] = rows.map((e) => {
    const debtor = debtorById.get(e.debtor_id ?? "");
    const portfolio = debtor?.portfolio_id ? portfolioById.get(debtor.portfolio_id) : undefined;
    const agent = agentById.get(e.agent_id ?? "");
    return {
      id: e.id,
      debtor: {
        id: e.debtor_id ?? "",
        name: debtor?.name ?? "",
        phone: debtor?.phone_primary ?? "",
        altPhone: debtor?.phone_alternate ?? undefined,
        loanAmount: debtor ? Number(debtor.loan_amount ?? 0) : 0,
        dpd: debtor?.dpd ?? 0,
        aiScore: debtor?.ai_score ?? 0,
        scoreReason: debtor?.ai_score_reason ?? "",
        lastContacted: debtor?.last_contacted_at ?? null,
        portfolio: portfolio?.name ?? "",
        language: "English",
        queueStatus: "escalated",
        scheduledAt: "—",
      },
      reason: e.reason ?? "",
      priority: (e.priority as EscalationPriority) ?? "normal",
      notes: e.notes ?? "",
      agentId: agent?.email ?? "",
      agentName: agent?.name ?? "",
      createdAt: e.created_at ?? "",
      resolved: e.resolved ?? false,
    };
  });

  localStorage.setItem(KEY, JSON.stringify(escalations));
  window.dispatchEvent(new CustomEvent("escalations-updated"));
}

/** Tells the manager; a borrower with an account also goes in the manager's Escalations list. */
export async function saveEscalation(
  e: Pick<Escalation, "reason" | "priority" | "notes"> & {
    debtor: { id: string; name: string; phone: string };
  },
): Promise<void> {
  await escalateToManager({
    data: {
      accessToken: await getAccessToken(),
      debtorId: isUuid(e.debtor.id) ? e.debtor.id : undefined,
      contact: [e.debtor.name, e.debtor.phone].filter(Boolean).join(" · ").slice(0, 120),
      reason: e.reason,
      priority: e.priority,
      notes: e.notes.slice(0, 2000),
    },
  });
  await refreshEscalations();
}

export async function resolveEscalation(id: string): Promise<void> {
  const { error } = await supabase.from("escalations").update({ resolved: true }).eq("id", id);
  if (error) throw error;
  await refreshEscalations();
}
