// Sales reports server action (2026-11-29, phase 4). Loads exactly what buildSalesReport needs,
// scoped by role: a salesperson's report covers ONLY leads they own, demos on those leads or
// that they presented, their own logged activity and tasks — never colleagues'. A superadmin's
// covers the whole team, with one row per salesperson.

import type { SupabaseClient } from "@supabase/supabase-js";
import { createServerFn } from "@tanstack/react-start";
import { z, tokenSchema } from "./schemas";
import { getSupabaseAdmin } from "./supabase-admin.server";
import { verifySalesCaller } from "./sales.server";
import {
  buildSalesReport,
  type ReportActivity,
  type ReportDemo,
  type ReportFeedback,
  type ReportLead,
  type ReportPerson,
  type ReportTask,
} from "./sales/sales-report";
import { todayIstKey } from "./date-filter";

const db = () => getSupabaseAdmin() as unknown as SupabaseClient;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const PAGE = 1000;

/** Reads every row a query matches, a page at a time (PostgREST caps each read). */
async function all<T>(
  build: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < PAGE || out.length >= 50_000) break;
  }
  return out;
}

async function inChunks<T>(ids: string[], read: (part: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 300) out.push(...(await read(ids.slice(i, i + 300))));
  return out;
}

export const getSalesReport = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, from: day, to: day }).parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await verifySalesCaller(data.accessToken);
    if (!caller) throw new Error("Not allowed — sign in with a sales account.");
    const today = todayIstKey();
    let { from, to } = data;
    if (to > today) to = today;
    if (from > to) from = to;
    const days = (Date.parse(to) - Date.parse(from)) / 86400_000 + 1;
    if (days > 366) throw new Error("Pick a period of at most a year.");

    const me = caller.rule.kind === "sales" ? caller.salesUserId! : null;

    const peopleAll = await all<ReportPerson>((a, b) =>
      db().from("sales_users").select("id, name, is_active").order("name").range(a, b),
    );
    const people = me ? peopleAll.filter((p) => p.id === me) : peopleAll;

    const leads = await all<ReportLead>((a, b) => {
      let q = db()
        .from("sales_leads")
        .select(
          "id, company_name, owner_id, source, stage, furthest_stage, created_at, stage_changed_at, deal_monthly, lost_reason",
        )
        .order("created_at")
        .range(a, b);
      if (me) q = q.eq("owner_id", me);
      return q;
    });
    for (const l of leads) l.deal_monthly = l.deal_monthly == null ? null : Number(l.deal_monthly);
    const leadIds = leads.map((l) => l.id);

    // Demos: on the caller's leads, plus (for a salesperson) any they presented elsewhere.
    let demos = await inChunks(leadIds, (part) =>
      all<ReportDemo>((a, b) =>
        db()
          .from("sales_demos")
          .select("id, lead_id, presenter_id, status, done_at")
          .in("lead_id", part)
          .range(a, b),
      ),
    );
    if (me) {
      const presented = await all<ReportDemo>((a, b) =>
        db()
          .from("sales_demos")
          .select("id, lead_id, presenter_id, status, done_at")
          .eq("presenter_id", me)
          .range(a, b),
      );
      const seen = new Set(demos.map((d) => d.id));
      demos = [...demos, ...presented.filter((d) => !seen.has(d.id))];
    }

    const feedback = await inChunks(
      demos.map((d) => d.id),
      (part) =>
        all<ReportFeedback>((a, b) =>
          db()
            .from("sales_demo_feedback")
            .select(
              "demo_id, submitted_at, overall_rating, clarity_rating, buy_likelihood, features_of_interest, concerns, next_step",
            )
            .in("demo_id", part)
            .not("submitted_at", "is", null)
            .range(a, b),
        ),
    );

    // Logged activity: the caller's own (salesperson) or everyone's, for the period plus 12
    // months of history isn't needed — activity is only counted inside the period.
    const since = `${from}T00:00:00+05:30`;
    const until = `${to}T23:59:59.999+05:30`;
    const activities = await all<ReportActivity>((a, b) => {
      let q = db()
        .from("sales_activities")
        .select("kind, actor_sales_id, occurred_at")
        .gte("occurred_at", since)
        .lte("occurred_at", until)
        .not("actor_sales_id", "is", null)
        .range(a, b);
      if (me) q = q.eq("actor_sales_id", me);
      return q;
    });

    const tasks = await all<ReportTask>((a, b) => {
      let q = db()
        .from("sales_tasks")
        .select("assigned_to, due_date, done_at")
        .is("done_at", null)
        .range(a, b);
      if (me) q = q.eq("assigned_to", me);
      return q;
    });

    const report = buildSalesReport({
      leads,
      activities,
      demos,
      feedback,
      tasks,
      people,
      range: { from, to },
      today,
    });
    return { ...report, scope: me ? ("mine" as const) : ("team" as const) };
  });
