import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, Loader2, Star } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  ExcelButton,
  SuperadminDateFilter,
  useSuperadminRange,
} from "@/components/superadmin/usage-shared";
import { getAccessToken } from "@/lib/access-token";
import { boundedRange } from "@/lib/superadmin-range";
import { downloadXlsx } from "@/lib/xlsx-export";
import { getSalesReport } from "@/lib/sales-report.server";
import { NEXT_STEPS } from "@/lib/sales/demo-rules";
import { fmtMoney } from "@/lib/sales/sales-store";

export const Route = createFileRoute("/sales/reports")({
  head: () => ({ meta: [{ title: "Sales Reports · SamvadX" }] }),
  component: SalesReportsPage,
});

type Report = Awaited<ReturnType<typeof getSalesReport>>;

const pctText = (v: number | null) => (v == null ? "—" : `${Math.round(v * 100)}%`);
const num = (v: number | null, digits = 1) => (v == null ? "—" : v.toFixed(digits));
const stepLabel = (k: string) => NEXT_STEPS.find((n) => n.key === k)?.label ?? k;
const monthLabel = (m: string) =>
  new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-IN", {
    month: "short",
    year: "2-digit",
    timeZone: "UTC",
  });

function SalesReportsPage() {
  const [range, setRange] = useSuperadminRange();
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = boundedRange(range);
      const token = await getAccessToken();
      setReport(await getSalesReport({ data: { accessToken: token, from: r.from, to: r.to } }));
      setError(null);
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      setError(m);
      toast.error(m);
    } finally {
      setLoading(false);
    }
  }, [range]);

  useEffect(() => {
    void load();
  }, [load]);

  async function exportExcel() {
    if (!report) return;
    const r = report;
    await downloadXlsx(`samvadx-sales-report-${r.range.from}_to_${r.range.to}.xlsx`, [
      {
        name: "Summary",
        headers: ["Measure", "Value"],
        rows: [
          ["Period", `${r.range.from} to ${r.range.to}`],
          ["Covers", r.scope === "mine" ? "My leads only" : "Whole sales team"],
          ["New leads", r.summary.newLeads],
          ["Demos held", r.summary.demosHeld],
          ["Won", r.summary.won],
          ["Lost", r.summary.lost],
          ["Win rate", pctText(r.summary.winRate)],
          ["Won — value per month (₹)", r.summary.wonValue],
          ["Open leads now", r.summary.openLeads],
          ["Open pipeline — value per month (₹)", r.summary.openValue],
          [
            "Average days from lead to won",
            r.summary.avgDaysToWin == null ? "" : Math.round(r.summary.avgDaysToWin),
          ],
        ],
      },
      {
        name: "Funnel",
        headers: ["Stage reached", "Leads", "Share of new leads"],
        rows: r.funnel.map((f) => [f.label, f.count, pctText(f.share)]),
      },
      {
        name: "By source",
        headers: ["Source", "New leads", "Reached a demo", "Won", "Conversion"],
        rows: r.bySource.map((s) => [
          s.label,
          s.created,
          s.reachedDemo,
          s.won,
          pctText(s.conversion),
        ]),
      },
      {
        name: "By salesperson",
        headers: [
          "Salesperson",
          "Active",
          "Open leads",
          "Open value / month (₹)",
          "New leads",
          "Calls",
          "Emails",
          "Meetings",
          "Notes",
          "Demos held",
          "Won",
          "Lost",
          "Win rate",
          "Won value / month (₹)",
          "Overdue tasks",
          "Avg demo rating (of 5)",
        ],
        rows: r.byPerson.map((p) => [
          p.name,
          p.active ? "Yes" : "No",
          p.openLeads,
          p.openValue,
          p.newLeads,
          p.calls,
          p.emails,
          p.meetings,
          p.notes,
          p.demosHeld,
          p.won,
          p.lost,
          pctText(p.winRate),
          p.wonValue,
          p.overdueTasks,
          p.avgDemoRating == null ? "" : Number(p.avgDemoRating.toFixed(1)),
        ]),
      },
      {
        name: "Lost reasons",
        headers: ["Reason", "Leads"],
        rows: r.lossReasons.map((x) => [x.reason, x.count]),
      },
      {
        name: "Demo feedback",
        headers: ["Measure", "Value"],
        rows: [
          ["Answers", r.demoFeedback.responses],
          ["Average overall (of 5)", num(r.demoFeedback.avgOverall)],
          ["Average clarity (of 5)", num(r.demoFeedback.avgClarity)],
          ["Average likely to buy (of 10)", num(r.demoFeedback.avgBuy)],
          ...r.demoFeedback.features.map((f) => [`Liked: ${f.name}`, f.count] as [string, number]),
          ...r.demoFeedback.nextSteps.map(
            (s) => [`Wants: ${stepLabel(s.step)}`, s.count] as [string, number],
          ),
        ],
      },
      {
        name: "Concerns",
        headers: ["Date", "Company", "Concern"],
        rows: r.demoFeedback.concerns.map((c) => [c.day, c.company, c.concern]),
      },
      {
        name: "By month",
        headers: ["Month", "New leads", "Demos held", "Won", "Won value / month (₹)"],
        rows: r.monthly.map((m) => [m.month, m.newLeads, m.demosHeld, m.won, m.wonValue]),
      },
    ]);
  }

  return (
    <div className="space-y-4 p-4 md:p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Sales Reports</h1>
          <p className="text-xs text-muted-foreground">
            {report?.scope === "mine"
              ? "Your own leads, demos and activity."
              : "The whole sales team."}{" "}
            Values are monthly deal values entered on each lead.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SuperadminDateFilter value={range} onChange={setRange} />
          <ExcelButton onExport={exportExcel} disabled={!report} />
        </div>
      </header>

      {error && (
        <div className="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          <AlertTriangle className="h-4 w-4" /> {error}
        </div>
      )}

      {loading && !report ? (
        <div className="flex items-center justify-center py-16 text-sm text-muted-foreground">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading…
        </div>
      ) : report ? (
        <>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4 lg:grid-cols-8">
            <Kpi label="New leads" value={String(report.summary.newLeads)} />
            <Kpi label="Demos held" value={String(report.summary.demosHeld)} />
            <Kpi label="Won" value={String(report.summary.won)} />
            <Kpi label="Lost" value={String(report.summary.lost)} />
            <Kpi
              label="Win rate"
              value={pctText(report.summary.winRate)}
              hint="won ÷ (won + lost) in the period"
            />
            <Kpi label="Won / month" value={fmtMoney(report.summary.wonValue)} />
            <Kpi
              label="Open pipeline / month"
              value={fmtMoney(report.summary.openValue)}
              hint={`${report.summary.openLeads} open leads, today`}
            />
            <Kpi
              label="Days to win"
              value={
                report.summary.avgDaysToWin == null
                  ? "—"
                  : String(Math.round(report.summary.avgDaysToWin))
              }
              hint="average, lead created → won"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">How far new leads got</CardTitle>
                <p className="text-[11px] text-muted-foreground">
                  Leads created in the period, by the furthest stage each reached (a lead lost after
                  its demo still counts as reaching the demo).
                </p>
              </CardHeader>
              <CardContent className="space-y-1.5 text-xs">
                {report.funnel.map((f) => (
                  <div key={f.stage} className="flex items-center gap-2">
                    <div className="w-28 shrink-0 text-muted-foreground">{f.label}</div>
                    <div className="h-5 flex-1 overflow-hidden rounded bg-muted">
                      <div
                        className="h-full rounded bg-primary/70"
                        style={{ width: `${Math.round((f.share ?? 0) * 100)}%` }}
                      />
                    </div>
                    <div className="w-16 shrink-0 text-right tabular-nums">
                      {f.count} <span className="text-muted-foreground">{pctText(f.share)}</span>
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">By source</CardTitle>
              </CardHeader>
              <CardContent className="p-0">
                <Table
                  headers={["Source", "New", "Reached demo", "Won", "Conversion"]}
                  rows={report.bySource.map((s) => [
                    s.label,
                    s.created,
                    s.reachedDemo,
                    s.won,
                    pctText(s.conversion),
                  ])}
                  empty="No new leads in this period."
                />
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">
                {report.scope === "mine" ? "My numbers" : "By salesperson"}
              </CardTitle>
              <p className="text-[11px] text-muted-foreground">
                Calls, emails, meetings and notes are what each person logged on lead timelines in
                the period. Open leads and overdue tasks are as of today.
              </p>
            </CardHeader>
            <CardContent className="overflow-x-auto p-0">
              <Table
                headers={[
                  "Salesperson",
                  "Open leads",
                  "Open / month",
                  "New",
                  "Calls",
                  "Emails",
                  "Meetings",
                  "Notes",
                  "Demos",
                  "Won",
                  "Lost",
                  "Win rate",
                  "Won / month",
                  "Overdue tasks",
                  "Demo rating",
                ]}
                rows={report.byPerson.map((p) => [
                  <span key="n">
                    {p.name}
                    {!p.active && (
                      <Badge variant="outline" className="ml-1 text-[9px]">
                        left
                      </Badge>
                    )}
                  </span>,
                  p.openLeads,
                  fmtMoney(p.openValue),
                  p.newLeads,
                  p.calls,
                  p.emails,
                  p.meetings,
                  p.notes,
                  p.demosHeld,
                  p.won,
                  p.lost,
                  pctText(p.winRate),
                  fmtMoney(p.wonValue),
                  p.overdueTasks > 0 ? (
                    <span key="o" className="text-destructive">
                      {p.overdueTasks}
                    </span>
                  ) : (
                    0
                  ),
                  p.avgDemoRating == null ? "—" : `${p.avgDemoRating.toFixed(1)}/5`,
                ])}
                empty="No salespeople yet."
              />
            </CardContent>
          </Card>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Why deals were lost</CardTitle>
              </CardHeader>
              <CardContent className="p-0">
                <Table
                  headers={["Reason", "Leads"]}
                  rows={report.lossReasons.map((x) => [x.reason, x.count])}
                  empty="No lost leads in this period."
                />
              </CardContent>
            </Card>

            <Card className="lg:col-span-2">
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-sm">
                  <Star className="h-4 w-4" /> What demo attendees said
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                {report.demoFeedback.responses === 0 ? (
                  <p className="text-muted-foreground">No feedback answers in this period.</p>
                ) : (
                  <>
                    <div className="grid grid-cols-4 gap-2">
                      <Mini label="Answers" value={String(report.demoFeedback.responses)} />
                      <Mini label="Overall" value={`${num(report.demoFeedback.avgOverall)}/5`} />
                      <Mini label="Clarity" value={`${num(report.demoFeedback.avgClarity)}/5`} />
                      <Mini label="Likely to buy" value={`${num(report.demoFeedback.avgBuy)}/10`} />
                    </div>
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      <div>
                        <div className="mb-1 font-medium">What mattered most</div>
                        {report.demoFeedback.features.map((f) => (
                          <div
                            key={f.name}
                            className="flex justify-between border-b border-border py-0.5"
                          >
                            <span>{f.name}</span>
                            <span className="tabular-nums">{f.count}</span>
                          </div>
                        ))}
                      </div>
                      <div>
                        <div className="mb-1 font-medium">What they want next</div>
                        {report.demoFeedback.nextSteps.map((s) => (
                          <div
                            key={s.step}
                            className="flex justify-between border-b border-border py-0.5"
                          >
                            <span>{stepLabel(s.step)}</span>
                            <span className="tabular-nums">{s.count}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                    {report.demoFeedback.concerns.length > 0 && (
                      <div>
                        <div className="mb-1 font-medium">Concerns</div>
                        <ul className="max-h-48 space-y-1 overflow-y-auto">
                          {report.demoFeedback.concerns.map((c, i) => (
                            <li
                              key={i}
                              className="rounded border border-border bg-muted/20 px-2 py-1"
                            >
                              <span className="text-muted-foreground">
                                {c.day} · {c.company}:
                              </span>{" "}
                              {c.concern}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </>
                )}
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Last 12 months</CardTitle>
            </CardHeader>
            <CardContent className="overflow-x-auto p-0">
              <Table
                headers={["Month", "New leads", "Demos held", "Won", "Won / month"]}
                rows={report.monthly.map((m) => [
                  monthLabel(m.month),
                  m.newLeads,
                  m.demosHeld,
                  m.won,
                  fmtMoney(m.wonValue),
                ])}
                empty=""
              />
            </CardContent>
          </Card>
        </>
      ) : null}
    </div>
  );
}

function Kpi({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card>
      <CardContent className="p-3">
        <div className="text-[11px] text-muted-foreground">{label}</div>
        <div className="text-lg font-bold">{value}</div>
        {hint && <div className="text-[10px] text-muted-foreground">{hint}</div>}
      </CardContent>
    </Card>
  );
}

function Mini({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-border p-2">
      <div className="text-[10px] text-muted-foreground">{label}</div>
      <div className="font-semibold">{value}</div>
    </div>
  );
}

function Table({
  headers,
  rows,
  empty,
}: {
  headers: string[];
  rows: React.ReactNode[][];
  empty: string;
}) {
  return (
    <table className="w-full text-xs">
      <thead className="bg-muted/30 text-muted-foreground">
        <tr className="text-left">
          {headers.map((h, i) => (
            <th
              key={h}
              className={`whitespace-nowrap px-3 py-2 font-medium ${i > 0 ? "text-right" : ""}`}
            >
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="divide-y divide-border">
        {rows.length === 0 ? (
          <tr>
            <td colSpan={headers.length} className="px-3 py-6 text-center text-muted-foreground">
              {empty}
            </td>
          </tr>
        ) : (
          rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td
                  key={j}
                  className={`whitespace-nowrap px-3 py-2 ${j > 0 ? "text-right tabular-nums" : ""}`}
                >
                  {c}
                </td>
              ))}
            </tr>
          ))
        )}
      </tbody>
    </table>
  );
}
