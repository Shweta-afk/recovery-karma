import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, FileSpreadsheet, Info, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { DateRangeFilter } from "@/components/date-range-filter";
import { getAccessToken } from "@/lib/access-token";
import { errorText } from "@/lib/app-error";
import { todayIstKey, type DateRange } from "@/lib/date-filter";
import { downloadXlsx, reportFilename } from "@/lib/xlsx-export";
import { getManagerScorecard } from "@/lib/manager-scorecard.server";
import {
  change,
  daysWaiting,
  hours,
  inr,
  pct,
  SCORECARD_HEADERS,
  scorecardXlsxRows,
  type ScorecardRow,
} from "@/lib/manager-scorecard";

// Manager scorecard (2026-12-02): one row per manager — their team's results, how they run the
// team, and the work only a manager does. Counts from SQL manager_scorecard(); rules in
// lib/manager-scorecard.ts. Admins only.
export const Route = createFileRoute("/admin/manager-scorecard")({
  head: () => ({ meta: [{ title: "Manager Scorecard · SamvadX" }] }),
  component: ManagerScorecardPage,
});

const monthStart = () => `${todayIstKey().slice(0, 8)}01`;

/** Column heading with its meaning on hover; the same text is listed under the table. */
const COLUMNS: Array<{ key: string; label: string; help: string }> = [
  {
    key: "manager",
    label: "Manager",
    help: "Every active manager, plus anyone who still owns a live portfolio.",
  },
  {
    key: "coverage",
    label: "Coverage",
    help: "Accounts in the manager's live portfolios that were called at least once in the period, out of all of them. A portfolio belongs to its team's manager.",
  },
  {
    key: "contact",
    label: "Contact rate",
    help: "Calls on the manager's accounts (by anyone) that reached someone — any outcome except No Answer / Voicemail.",
  },
  {
    key: "collected",
    label: "Collected",
    help: "Completed payments received in the period on the manager's accounts — agent-entered and bank paid files. Arrow = against the same number of days just before.",
  },
  {
    key: "ptp",
    label: "PTPs kept",
    help: "Promises (and Partially Paid balances) due in the period, up to yesterday, where a payment came in between the promise and the end of its due date.",
  },
  {
    key: "esc",
    label: "Missed → admin",
    help: "Missed promises and callbacks that went to the manager, and how many were still open the next day so went on to admins. Fewer to admin = the manager follows up.",
  },
  {
    key: "idle",
    label: "Team idle",
    help: "Idle time of the agents on the manager's teams, out of their signed-in time. Finished days only — today is added overnight.",
  },
  {
    key: "audit",
    label: "Call reviews",
    help: "Auditor reviews of the team's calls in the period: average score, and how many the manager has opened.",
  },
  {
    key: "insights",
    label: "Insights",
    help: "Lookups the manager ran in the period, and what they cost from the wallet.",
  },
  { key: "own", label: "Own calls", help: "Calls the manager placed themself." },
  {
    key: "waiting",
    label: "Waiting on them",
    help: "Retention requests on their portfolios waiting for the manager now, and how long the oldest has waited.",
  },
];

function Trend({ delta, money }: { delta: number | null; money?: boolean }) {
  if (delta == null || Math.abs(delta) < (money ? 1 : 0.005)) return null;
  const up = delta > 0;
  const Icon = up ? ArrowUp : ArrowDown;
  return (
    <span
      className={`ml-1 inline-flex items-center text-xs ${up ? "text-emerald-600" : "text-red-600"}`}
      title="Against the previous period"
    >
      <Icon className="h-3 w-3" />
      {money ? inr(Math.abs(delta)) : `${Math.round(Math.abs(delta) * 100)} pts`}
    </span>
  );
}

const sub = "block text-xs text-muted-foreground";

function ManagerScorecardPage() {
  const [range, setRange] = useState<DateRange>({ from: monthStart(), to: todayIstKey() });
  const [data, setData] = useState<Awaited<ReturnType<typeof getManagerScorecard>> | null>(null);
  const [loading, setLoading] = useState(false);
  const [showHelp, setShowHelp] = useState(false);

  // Both ends are needed; a cleared end falls back to this month so the page never goes blank.
  const from = range.from || monthStart();
  const to = range.to || todayIstKey();

  useEffect(() => {
    let live = true;
    setLoading(true);
    (async () => {
      try {
        const r = await getManagerScorecard({
          data: { accessToken: await getAccessToken(), from, to },
        });
        if (live) setData(r);
      } catch (e) {
        if (live) toast.error(errorText(e, "Could not load the scorecard"));
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [from, to]);

  const rows = useMemo(() => data?.rows ?? [], [data]);
  const totals = useMemo(() => {
    const sum = (f: (r: ScorecardRow) => number) => rows.reduce((s, r) => s + f(r), 0);
    return { collected: sum((r) => r.collected), prev: sum((r) => r.prev?.collected ?? 0) };
  }, [rows]);

  const exportXlsx = () =>
    downloadXlsx(reportFilename("manager-scorecard", { from, to }), [
      { name: "Manager Scorecard", headers: SCORECARD_HEADERS, rows: scorecardXlsxRows(rows) },
    ]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            Manager Scorecard
          </h1>
          <p className="text-sm text-muted-foreground">
            Each manager's team results, how they run the team, and the work only a manager does.
            {data && (
              <>
                {" "}
                Arrows compare with {data.prevFrom} → {data.prevTo}.
              </>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <DateRangeFilter value={range} onChange={setRange} />
          <Button
            size="sm"
            variant="outline"
            className="gap-2"
            disabled={!rows.length}
            onClick={() => void exportXlsx()}
          >
            <FileSpreadsheet className="h-4 w-4" /> Excel
          </Button>
        </div>
      </div>

      {data && (
        <div className="grid gap-3 sm:grid-cols-3">
          <Card className="p-4">
            <p className="text-xs text-muted-foreground">Managers</p>
            <p className="text-2xl font-semibold">{rows.length}</p>
          </Card>
          <Card className="p-4">
            <p className="text-xs text-muted-foreground">Collected, all managers</p>
            <p className="text-2xl font-semibold">
              {inr(totals.collected)}
              <Trend delta={totals.collected - totals.prev} money />
            </p>
          </Card>
          <Card className="p-4">
            <p className="text-xs text-muted-foreground">Retention requests waiting on managers</p>
            <p className="text-2xl font-semibold">{rows.reduce((s, r) => s + r.waiting, 0)}</p>
          </Card>
        </div>
      )}

      <Card className="overflow-x-auto p-0">
        <table className="w-full min-w-[1100px] text-sm">
          <thead className="border-b bg-muted/40 text-left">
            <tr>
              {COLUMNS.map((c) => (
                <th key={c.key} className="px-3 py-2 font-medium whitespace-nowrap" title={c.help}>
                  {c.label}
                  <Info className="ml-1 inline h-3 w-3 text-muted-foreground" />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading && !rows.length && (
              <tr>
                <td
                  colSpan={COLUMNS.length}
                  className="px-3 py-8 text-center text-muted-foreground"
                >
                  <Loader2 className="mx-auto h-5 w-5 animate-spin" />
                </td>
              </tr>
            )}
            {!loading && !rows.length && (
              <tr>
                <td
                  colSpan={COLUMNS.length}
                  className="px-3 py-8 text-center text-muted-foreground"
                >
                  No managers yet.
                </td>
              </tr>
            )}
            {rows.map((r) => {
              const waitDays = daysWaiting(r.oldestWaiting);
              return (
                <tr
                  key={r.managerId}
                  className={`border-b align-top ${loading ? "opacity-60" : ""}`}
                >
                  <td className="px-3 py-2">
                    <span className="font-medium">{r.managerName}</span>
                    {!r.isActive && (
                      <Badge variant="destructive" className="ml-2">
                        Deactivated
                      </Badge>
                    )}
                    <span className={sub}>
                      {r.portfolios} live portfolio{r.portfolios === 1 ? "" : "s"} · {r.agents}{" "}
                      agent
                      {r.agents === 1 ? "" : "s"}
                    </span>
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {pct(r.coverage)}
                    <Trend delta={change(r.coverage, r.prev?.coverage)} />
                    <span className={sub}>
                      {r.worked.toLocaleString("en-IN")} of {r.accounts.toLocaleString("en-IN")}
                    </span>
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {pct(r.contactRate)}
                    <Trend delta={change(r.contactRate, r.prev?.contactRate)} />
                    <span className={sub}>
                      {r.contacts.toLocaleString("en-IN")} of {r.calls.toLocaleString("en-IN")}{" "}
                      calls
                    </span>
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap font-medium">
                    {inr(r.collected)}
                    <Trend delta={r.prev ? r.collected - r.prev.collected : null} money />
                    {r.prev && <span className={sub}>before: {inr(r.prev.collected)}</span>}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {pct(r.ptpKeptRate)}
                    <Trend delta={change(r.ptpKeptRate, r.prev?.ptpKeptRate)} />
                    <span className={sub}>
                      {r.ptpsKept} of {r.ptpsDue} due · {r.ptpsMade} made
                    </span>
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    <span
                      className={
                        r.escalatedOnRate != null && r.escalatedOnRate >= 0.5 ? "text-red-600" : ""
                      }
                    >
                      {r.escAdmin} of {r.escManager}
                    </span>
                    <span className={sub}>{pct(r.escalatedOnRate)} went on</span>
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {pct(r.idleRate)}
                    <span className={sub}>
                      {hours(r.idleSeconds)} of {hours(r.signedInSeconds)}
                    </span>
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {r.audits ? `${Math.round(r.auditAvg ?? 0)}% avg` : "—"}
                    <span className={sub}>
                      {r.audits ? `${r.auditsSeen} of ${r.audits} opened` : "none reviewed"}
                    </span>
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {r.lookups}
                    <span className={sub}>{inr(r.lookupCost)}</span>
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {r.ownCalls.toLocaleString("en-IN")}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    <span
                      className={
                        waitDays != null && waitDays >= 3 ? "text-red-600 font-medium" : ""
                      }
                    >
                      {r.waiting}
                    </span>
                    {waitDays != null && <span className={sub}>oldest {waitDays} d</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>

      <Card className="p-4">
        <button
          type="button"
          className="flex items-center gap-2 text-sm font-medium"
          onClick={() => setShowHelp((v) => !v)}
        >
          <Info className="h-4 w-4" /> How to read this page {showHelp ? "▲" : "▼"}
        </button>
        {showHelp && (
          <dl className="mt-3 space-y-2 text-sm">
            {COLUMNS.map((c) => (
              <div key={c.key}>
                <dt className="font-medium">{c.label}</dt>
                <dd className="text-muted-foreground">{c.help}</dd>
              </div>
            ))}
            <div>
              <dt className="font-medium">What this does not show</dt>
              <dd className="text-muted-foreground">
                How fast a manager acts on settlements, or when managers sign in — SamvadX does not
                record those yet. Collections are only those recorded in SamvadX.
              </dd>
            </div>
          </dl>
        )}
      </Card>
    </div>
  );
}
