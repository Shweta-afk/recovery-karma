// Sales reports (2026-11-29, phase 4) — pure. Every number on /sales/reports and in its Excel
// file comes from buildSalesReport. Tested in scripts/sales-report.test.ts.
//
// Dates: every "in the period" test uses the IST calendar day (same rule as the rest of SamvadX).
// A lead is WON / LOST in the period when its stage is won/lost and stage_changed_at falls in it.
// The funnel follows leads CREATED in the period and asks how far each got (furthest_stage), so
// a lead lost after a demo still counts as having reached the demo.

import { SALES_SOURCES, reached, sourceLabel, stageLabel } from "./sales-rules";

export interface ReportLead {
  id: string;
  company_name: string;
  owner_id: string | null;
  source: string;
  stage: string;
  furthest_stage: string;
  created_at: string;
  stage_changed_at: string;
  deal_monthly: number | null;
  lost_reason: string | null;
}

export interface ReportActivity {
  kind: string;
  actor_sales_id: string | null;
  occurred_at: string;
}

export interface ReportDemo {
  id: string;
  lead_id: string;
  presenter_id: string | null;
  status: string;
  done_at: string | null;
}

export interface ReportFeedback {
  demo_id: string;
  submitted_at: string | null;
  overall_rating: number | null;
  clarity_rating: number | null;
  buy_likelihood: number | null;
  features_of_interest: string[] | null;
  concerns: string | null;
  next_step: string | null;
}

export interface ReportTask {
  assigned_to: string | null;
  due_date: string;
  done_at: string | null;
}

export interface ReportPerson {
  id: string;
  name: string;
  is_active: boolean;
}

export interface ReportInput {
  leads: ReportLead[];
  activities: ReportActivity[];
  demos: ReportDemo[];
  feedback: ReportFeedback[];
  tasks: ReportTask[];
  people: ReportPerson[];
  range: { from: string; to: string };
  today: string;
}

/** IST calendar day of an instant. */
export function istDay(iso: string | null | undefined): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  return new Date(t + 5.5 * 3600_000).toISOString().slice(0, 10);
}

const inRange = (iso: string | null | undefined, r: { from: string; to: string }) => {
  const d = istDay(iso);
  return !!d && d >= r.from && d <= r.to;
};

const avg = (ns: number[]) => (ns.length ? ns.reduce((a, b) => a + b, 0) / ns.length : null);
const pct = (n: number, d: number) => (d > 0 ? n / d : null);
const money = (n: number | null) => Number(n) || 0;

export const FUNNEL_STEPS = [
  "new",
  "contacted",
  "demo_booked",
  "demo_done",
  "proposal",
  "negotiation",
  "won",
] as const;

const isOpen = (stage: string) => stage !== "won" && stage !== "lost";

export function buildSalesReport(input: ReportInput) {
  const { leads, activities, demos, feedback, tasks, people, range, today } = input;
  const leadById = new Map(leads.map((l) => [l.id, l]));
  const demoById = new Map(demos.map((d) => [d.id, d]));

  const created = leads.filter((l) => inRange(l.created_at, range));
  const wonIn = leads.filter((l) => l.stage === "won" && inRange(l.stage_changed_at, range));
  const lostIn = leads.filter((l) => l.stage === "lost" && inRange(l.stage_changed_at, range));
  const demosHeld = demos.filter((d) => d.status === "done" && inRange(d.done_at, range));
  const open = leads.filter((l) => isOpen(l.stage));
  const fbIn = feedback.filter((f) => f.submitted_at && inRange(f.submitted_at, range));

  const daysToWin = wonIn
    .map((l) => (Date.parse(l.stage_changed_at) - Date.parse(l.created_at)) / 86400_000)
    .filter((n) => Number.isFinite(n) && n >= 0);

  const summary = {
    newLeads: created.length,
    demosHeld: demosHeld.length,
    won: wonIn.length,
    lost: lostIn.length,
    winRate: pct(wonIn.length, wonIn.length + lostIn.length),
    wonValue: wonIn.reduce((s, l) => s + money(l.deal_monthly), 0),
    openLeads: open.length,
    openValue: open.reduce((s, l) => s + money(l.deal_monthly), 0),
    avgDaysToWin: avg(daysToWin),
  };

  const funnel = FUNNEL_STEPS.map((step) => {
    const n = created.filter((l) => reached(l.furthest_stage, step)).length;
    return { stage: step, label: stageLabel(step), count: n, share: pct(n, created.length) };
  });

  const bySource = SALES_SOURCES.map((s) => {
    const rows = created.filter((l) => l.source === s.key);
    const demo = rows.filter((l) => reached(l.furthest_stage, "demo_done")).length;
    const won = rows.filter((l) => l.stage === "won").length;
    return {
      source: s.key,
      label: sourceLabel(s.key),
      created: rows.length,
      reachedDemo: demo,
      won,
      conversion: pct(won, rows.length),
    };
  }).filter((r) => r.created > 0);

  // Per salesperson. Demo ratings: answers in the period on demos they presented.
  const byPerson = people.map((p) => {
    const mine = leads.filter((l) => l.owner_id === p.id);
    const myOpen = mine.filter((l) => isOpen(l.stage));
    const acts = activities.filter(
      (a) => a.actor_sales_id === p.id && inRange(a.occurred_at, range),
    );
    const count = (k: string) => acts.filter((a) => a.kind === k).length;
    const won = mine.filter((l) => l.stage === "won" && inRange(l.stage_changed_at, range)).length;
    const lost = mine.filter(
      (l) => l.stage === "lost" && inRange(l.stage_changed_at, range),
    ).length;
    const presented = new Set(demos.filter((d) => d.presenter_id === p.id).map((d) => d.id));
    const ratings = fbIn
      .filter((f) => presented.has(f.demo_id))
      .map((f) => f.overall_rating)
      .filter((n): n is number => n != null);
    return {
      id: p.id,
      name: p.name,
      active: p.is_active,
      openLeads: myOpen.length,
      openValue: myOpen.reduce((s, l) => s + money(l.deal_monthly), 0),
      newLeads: mine.filter((l) => inRange(l.created_at, range)).length,
      calls: count("call"),
      emails: count("email"),
      meetings: count("meeting"),
      notes: count("note"),
      demosHeld: demosHeld.filter((d) => d.presenter_id === p.id).length,
      won,
      lost,
      winRate: pct(won, won + lost),
      wonValue: mine
        .filter((l) => l.stage === "won" && inRange(l.stage_changed_at, range))
        .reduce((s, l) => s + money(l.deal_monthly), 0),
      overdueTasks: tasks.filter((t) => t.assigned_to === p.id && !t.done_at && t.due_date < today)
        .length,
      avgDemoRating: avg(ratings),
    };
  });

  // Why deals were lost — grouped by the words used, most common first.
  const reasons = new Map<string, { reason: string; count: number }>();
  for (const l of lostIn) {
    const raw = (l.lost_reason ?? "").trim() || "No reason given";
    const key = raw
      .toLowerCase()
      .replace(/\s+/g, " ")
      .replace(/[.!]+$/, "");
    const r = reasons.get(key) ?? { reason: raw, count: 0 };
    r.count += 1;
    reasons.set(key, r);
  }
  const lossReasons = [...reasons.values()].sort(
    (a, b) => b.count - a.count || a.reason.localeCompare(b.reason),
  );

  // Demo feedback in the period.
  const features = new Map<string, number>();
  const nextSteps = new Map<string, number>();
  for (const f of fbIn) {
    for (const x of f.features_of_interest ?? []) features.set(x, (features.get(x) ?? 0) + 1);
    if (f.next_step) nextSteps.set(f.next_step, (nextSteps.get(f.next_step) ?? 0) + 1);
  }
  const concerns = fbIn
    .filter((f) => f.concerns)
    .sort((a, b) => (b.submitted_at ?? "").localeCompare(a.submitted_at ?? ""))
    .map((f) => {
      const demo = demoById.get(f.demo_id);
      const lead = demo ? leadById.get(demo.lead_id) : undefined;
      return {
        company: lead?.company_name ?? "—",
        concern: f.concerns!,
        day: istDay(f.submitted_at),
      };
    });
  const demoFeedback = {
    responses: fbIn.length,
    avgOverall: avg(fbIn.map((f) => f.overall_rating).filter((n): n is number => n != null)),
    avgClarity: avg(fbIn.map((f) => f.clarity_rating).filter((n): n is number => n != null)),
    avgBuy: avg(fbIn.map((f) => f.buy_likelihood).filter((n): n is number => n != null)),
    features: [...features.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count),
    nextSteps: [...nextSteps.entries()]
      .map(([step, count]) => ({ step, count }))
      .sort((a, b) => b.count - a.count),
    concerns,
  };

  // Last 12 IST months up to the period's end.
  const months: string[] = [];
  const [y, m] = range.to.slice(0, 7).split("-").map(Number);
  for (let i = 11; i >= 0; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    months.push(d.toISOString().slice(0, 7));
  }
  const monthOf = (iso: string | null | undefined) => istDay(iso).slice(0, 7);
  const monthly = months.map((mo) => {
    const won = leads.filter((l) => l.stage === "won" && monthOf(l.stage_changed_at) === mo);
    return {
      month: mo,
      newLeads: leads.filter((l) => monthOf(l.created_at) === mo).length,
      demosHeld: demos.filter((d) => d.status === "done" && monthOf(d.done_at) === mo).length,
      won: won.length,
      wonValue: won.reduce((s, l) => s + money(l.deal_monthly), 0),
    };
  });

  return { range, summary, funnel, bySource, byPerson, lossReasons, demoFeedback, monthly };
}

export type SalesReport = ReturnType<typeof buildSalesReport>;
