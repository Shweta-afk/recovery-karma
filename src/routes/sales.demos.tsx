import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, ExternalLink, Loader2, Star } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getAccessToken } from "@/lib/access-token";
import { listDemos, type DemoListRow } from "@/lib/sales-demos.server";
import type { SalesPerson } from "@/lib/sales.server";
import { demoStatusLabel, demoWindow } from "@/lib/sales/demo-rules";
import { fmtDateTime, personName } from "@/lib/sales/sales-store";

export const Route = createFileRoute("/sales/demos")({
  head: () => ({ meta: [{ title: "Demos · SamvadX Sales" }] }),
  component: SalesDemosPage,
});

type Tab = "upcoming" | "needs_closing" | "done" | "all";

function SalesDemosPage() {
  const [rows, setRows] = useState<DemoListRow[]>([]);
  const [people, setPeople] = useState<SalesPerson[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("upcoming");

  const reload = useCallback(async () => {
    try {
      const token = await getAccessToken();
      const r = await listDemos({ data: { accessToken: token } });
      setRows(r.demos);
      setPeople(r.people);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const now = new Date();
  const groups = useMemo(() => {
    const upcoming: DemoListRow[] = [];
    const needsClosing: DemoListRow[] = [];
    const done: DemoListRow[] = [];
    for (const r of rows) {
      const w = demoWindow(r.scheduled_at, r.status, now);
      if (w === "upcoming" || w === "today") upcoming.push(r);
      else if (w === "past") needsClosing.push(r);
      else if (r.status === "done") done.push(r);
    }
    upcoming.sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at));
    return { upcoming, needsClosing, done };
    // `now` changes every render; the list only needs re-grouping when rows change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);

  const shown =
    tab === "upcoming"
      ? groups.upcoming
      : tab === "needs_closing"
        ? groups.needsClosing
        : tab === "done"
          ? groups.done
          : rows;

  const doneWithFeedback = groups.done.filter((d) => d.feedback_received > 0).length;

  const TABS: { key: Tab; label: string; count: number }[] = [
    { key: "upcoming", label: "Upcoming", count: groups.upcoming.length },
    { key: "needs_closing", label: "Needs closing", count: groups.needsClosing.length },
    { key: "done", label: "Done", count: groups.done.length },
    { key: "all", label: "All", count: rows.length },
  ];

  return (
    <div className="space-y-4 p-4 md:p-6">
      <header>
        <h1 className="text-xl font-semibold tracking-tight">Demos</h1>
        <p className="text-xs text-muted-foreground">
          Book a demo from a lead's page. After it happens, mark it done there to send the feedback
          link.
        </p>
      </header>

      {error && (
        <div className="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          <AlertTriangle className="h-4 w-4" /> {error}
        </div>
      )}

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Kpi label="Upcoming" value={groups.upcoming.length} />
        <Kpi
          label="Waiting to be closed"
          value={groups.needsClosing.length}
          warn={groups.needsClosing.length > 0}
        />
        <Kpi label="Done" value={groups.done.length} />
        <Kpi label="Done with feedback" value={doneWithFeedback} />
      </div>

      <div className="flex w-fit gap-1 rounded-lg border border-border bg-muted/40 p-1">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            className={`rounded-md px-3 py-1 text-xs font-medium ${
              tab === t.key
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {t.label} <span className="opacity-60">{t.count}</span>
          </button>
        ))}
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">{TABS.find((t) => t.key === tab)!.label}</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <table className="w-full text-xs">
            <thead className="bg-muted/30 text-muted-foreground">
              <tr className="text-left">
                <th className="px-3 py-2 font-medium">When</th>
                <th className="px-3 py-2 font-medium">Company</th>
                <th className="px-3 py-2 font-medium">Presenter</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Feedback</th>
                <th className="px-3 py-2 font-medium" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {loading ? (
                <tr>
                  <td colSpan={6} className="px-3 py-8 text-center text-muted-foreground">
                    <Loader2 className="mr-2 inline h-4 w-4 animate-spin" /> Loading…
                  </td>
                </tr>
              ) : shown.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-3 py-8 text-center text-muted-foreground">
                    Nothing here.
                  </td>
                </tr>
              ) : (
                shown.map((d) => {
                  const w = demoWindow(d.scheduled_at, d.status, now);
                  return (
                    <tr key={d.id} className="hover:bg-accent/30">
                      <td className="whitespace-nowrap px-3 py-2">
                        {fmtDateTime(d.scheduled_at)}
                        {w === "today" && (
                          <Badge
                            variant="outline"
                            className="ml-2 border-primary/40 text-[10px] text-primary"
                          >
                            Today
                          </Badge>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        <Link
                          to="/sales/leads/$id"
                          params={{ id: d.lead_id }}
                          className="font-medium text-foreground hover:underline"
                        >
                          {d.company_name}
                        </Link>
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {personName(people, d.presenter_id)}
                      </td>
                      <td className="px-3 py-2">
                        <Badge
                          variant="outline"
                          className={
                            w === "past"
                              ? "border-amber-500/40 text-amber-600"
                              : d.status === "done"
                                ? "border-success/40 text-success"
                                : ""
                          }
                        >
                          {w === "past" ? "Not closed" : demoStatusLabel(d.status)}
                        </Badge>
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {d.feedback_asked === 0 ? (
                          "—"
                        ) : (
                          <span className="inline-flex items-center gap-1">
                            <Star className="h-3 w-3" /> {d.feedback_received}/{d.feedback_asked}
                          </span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right">
                        {d.meeting_link && d.status === "scheduled" && (
                          <a
                            href={d.meeting_link}
                            target="_blank"
                            rel="noreferrer noopener"
                            className="mr-3 inline-flex items-center gap-1 text-primary hover:underline"
                          >
                            Join <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                        <Link
                          to="/sales/leads/$id"
                          params={{ id: d.lead_id }}
                          className="text-primary hover:underline"
                        >
                          Open
                        </Link>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}

function Kpi({ label, value, warn }: { label: string; value: number; warn?: boolean }) {
  return (
    <Card>
      <CardContent className="p-3">
        <div className="text-[11px] text-muted-foreground">{label}</div>
        <div className={`text-xl font-bold ${warn ? "text-amber-600" : ""}`}>{value}</div>
      </CardContent>
    </Card>
  );
}
