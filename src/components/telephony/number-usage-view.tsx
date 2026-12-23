// Number Usage page body, shared by /admin/number-usage and /manager/number-usage (2026-12-02).
// How the company's calling numbers were used on one day: Manual Dial and Call Queue calls per
// manager (a manager sees their own share against the rest of the company), whether each live
// portfolio has enough numbers, and each number's count against its daily cap.
// Data from getNumberUsage (number-usage.server.ts); rules in telephony/number-usage.ts.
import { useEffect, useMemo, useState } from "react";
import { FileSpreadsheet, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { getAccessToken } from "@/lib/access-token";
import { errorText } from "@/lib/app-error";
import { todayIstKey } from "@/lib/date-filter";
import { downloadXlsx } from "@/lib/xlsx-export";
import { getNumberUsage, type NumberUsageResult } from "@/lib/number-usage.server";
import { pct, VERDICT_LABEL, type PortfolioVerdict } from "@/lib/telephony/number-usage";
import { formatNumber } from "@/components/telephony/calling-numbers";

type Loaded = Extract<NumberUsageResult, { hasNumbers: true }>;

const VERDICT_STYLE: Record<PortfolioVerdict, string> = {
  ok: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  tight: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  short: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  no_numbers: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  idle: "bg-muted text-muted-foreground",
};
const DOT = { green: "bg-emerald-500", yellow: "bg-amber-500", red: "bg-red-500" } as const;

const usedFor = (n: { manual: boolean; ai: boolean }) =>
  n.ai ? "AI only" : n.manual ? "Manual Dial" : "Call Queue";

const fmt = (n: number) => n.toLocaleString("en-IN");

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <Card className="p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-2xl font-semibold">{value}</p>
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
    </Card>
  );
}

function Bar({ share }: { share: number }) {
  return (
    <div className="flex items-center gap-2">
      <div className="h-2 w-24 overflow-hidden rounded bg-muted">
        <div className="h-full bg-primary" style={{ width: `${Math.min(100, share * 100)}%` }} />
      </div>
      <span className="tabular-nums text-xs">{pct(share)}</span>
    </div>
  );
}

export function NumberUsageView() {
  const [day, setDay] = useState(todayIstKey());
  const [data, setData] = useState<NumberUsageResult | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let live = true;
    const load = async () => {
      setLoading(true);
      try {
        const r = await getNumberUsage({ data: { accessToken: await getAccessToken(), day } });
        if (live) setData(r);
      } catch (e) {
        if (live) toast.error(errorText(e, "Could not load number usage"));
      } finally {
        if (live) setLoading(false);
      }
    };
    void load();
    // Today's figures move with every call: refresh every 2 minutes.
    const t = day === todayIstKey() ? setInterval(() => void load(), 120_000) : null;
    return () => {
      live = false;
      if (t) clearInterval(t);
    };
  }, [day]);

  const r = data && data.hasNumbers ? (data as Loaded) : null;
  const hasAi = !!r && r.totals.aiNumbers > 0;
  const isManager = r?.scope === "manager";
  const short = useMemo(
    () =>
      r ? r.portfolios.filter((p) => p.verdict === "short" || p.verdict === "no_numbers") : [],
    [r],
  );

  const exportXlsx = () => {
    if (!r) return;
    void downloadXlsx(`number-usage-${r.day}.xlsx`, [
      {
        name: "By manager",
        headers: [
          "Manager",
          "Manual Dial calls",
          "Manual Dial share",
          "Call Queue calls",
          "Call Queue share",
          "AI calls",
        ],
        rows: r.managers.map((m) => [
          m.managerName,
          m.manualCalls,
          pct(m.manualShare),
          m.queueCalls,
          pct(m.queueShare),
          m.aiCalls,
        ]),
      },
      {
        name: "By portfolio",
        headers: [
          "Portfolio",
          "Manager",
          "Numbers",
          "Calls",
          "Heading for",
          "Numbers needed",
          "Calls on its numbers (all portfolios)",
          "Its numbers' daily limit",
          "Verdict",
        ],
        rows: r.portfolios.map((p) => [
          p.name,
          p.managerName,
          p.numbers,
          p.calls,
          p.projected,
          p.needed,
          p.numbersLoad,
          p.numbersCapacity,
          VERDICT_LABEL[p.verdict],
        ]),
      },
      {
        name: "By number",
        headers: ["Number", "Used for", "Calls", "Daily limit", "Portfolios", "Calls by manager"],
        rows: r.numbers.map((n) => [
          formatNumber(n.number),
          usedFor(n),
          n.calls,
          n.cap,
          n.portfolios.join(", "),
          n.byManager.map((b) => `${b.managerName} ${b.calls}`).join(", "),
        ]),
      },
    ]);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">Number Usage</h1>
          <p className="text-sm text-muted-foreground">
            {isManager
              ? "Your team's share of the company's calling numbers, and whether your portfolios have enough of them."
              : "How each manager's teams used the calling numbers, and which portfolios need more."}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Input
            type="date"
            value={day}
            max={todayIstKey()}
            onChange={(e) => e.target.value && setDay(e.target.value)}
            className="h-9 w-40"
          />
          <Button size="sm" variant="outline" className="gap-2" disabled={!r} onClick={exportXlsx}>
            <FileSpreadsheet className="h-4 w-4" /> Excel
          </Button>
          {loading && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
        </div>
      </div>

      {data && !data.hasNumbers && (
        <Card className="p-8 text-center text-sm text-muted-foreground">
          Your company doesn't have calling numbers of its own yet, so calls go out on the calling
          service's default number. Ask SamvadX for numbers.
        </Card>
      )}

      {r && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Tile
              label="Manual Dial calls"
              value={fmt(r.totals.manualCalls)}
              note={`of ${fmt(r.totals.manualCapacity)} a day on ${r.totals.manualNumbers} numbers`}
            />
            <Tile
              label="Call Queue calls"
              value={fmt(r.totals.queueCalls)}
              note={`of ${fmt(r.totals.queueCapacity)} a day on ${r.totals.queueNumbers} numbers`}
            />
            {hasAi && (
              <Tile
                label="AI calls"
                value={fmt(r.totals.aiCalls)}
                note={`of ${fmt(r.totals.aiCapacity)} a day on ${r.totals.aiNumbers} numbers kept for the AI`}
              />
            )}
            <Tile
              label="Numbers at their daily limit"
              value={fmt(r.totals.overCap)}
              note="calls carry on, but borrowers see the number more often"
            />
            <Tile
              label={r.totals.shiftElapsed >= 1 ? "Day finished" : "Shift gone by"}
              value={pct(Math.min(1, r.totals.shiftElapsed))}
              note={
                r.totals.shiftElapsed >= 1
                  ? "figures are final"
                  : "“heading for” scales today's calls to the full shift"
              }
            />
          </div>

          {short.length > 0 && (
            <Card className="border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
              {short.length} portfolio{short.length === 1 ? "" : "s"} need more numbers:{" "}
              {short.map((p) => p.name).join(", ")}.{" "}
              {isManager
                ? "Add numbers with the Calling numbers button on the portfolio."
                : "Their manager adds numbers with the Calling numbers button on the portfolio."}
            </Card>
          )}

          <section className="space-y-2">
            <h2 className="text-sm font-semibold">{isManager ? "Your share" : "By manager"}</h2>
            <Card className="overflow-x-auto p-0">
              <table className="w-full min-w-[640px] text-sm">
                <thead className="border-b bg-muted/40 text-left">
                  <tr>
                    <th className="px-3 py-2 font-medium">Manager</th>
                    <th className="px-3 py-2 font-medium">Manual Dial calls</th>
                    <th className="px-3 py-2 font-medium">Share of Manual Dial</th>
                    <th className="px-3 py-2 font-medium">Call Queue calls</th>
                    <th className="px-3 py-2 font-medium">Share of Call Queue</th>
                    {hasAi && <th className="px-3 py-2 font-medium">AI calls</th>}
                  </tr>
                </thead>
                <tbody>
                  {!r.managers.length && (
                    <tr>
                      <td
                        colSpan={hasAi ? 6 : 5}
                        className="px-3 py-6 text-center text-muted-foreground"
                      >
                        No calls on the company's numbers this day.
                      </td>
                    </tr>
                  )}
                  {r.managers.map((m) => (
                    <tr key={m.managerId} className="border-b">
                      <td className="px-3 py-2 font-medium">{m.managerName}</td>
                      <td className="px-3 py-2 tabular-nums">{fmt(m.manualCalls)}</td>
                      <td className="px-3 py-2">
                        <Bar share={m.manualShare} />
                      </td>
                      <td className="px-3 py-2 tabular-nums">{fmt(m.queueCalls)}</td>
                      <td className="px-3 py-2">
                        <Bar share={m.queueShare} />
                      </td>
                      {hasAi && <td className="px-3 py-2 tabular-nums">{fmt(m.aiCalls)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          </section>

          <section className="space-y-2">
            <h2 className="text-sm font-semibold">
              {isManager ? "Your portfolios" : "Portfolios"} — enough numbers?
            </h2>
            <Card className="overflow-x-auto p-0">
              <table className="w-full min-w-[860px] text-sm">
                <thead className="border-b bg-muted/40 text-left">
                  <tr>
                    <th className="px-3 py-2 font-medium">Portfolio</th>
                    {!isManager && <th className="px-3 py-2 font-medium">Manager</th>}
                    <th className="px-3 py-2 font-medium">Numbers</th>
                    <th className="px-3 py-2 font-medium">Calls</th>
                    <th
                      className="px-3 py-2 font-medium"
                      title="Calls so far scaled to the full shift"
                    >
                      Heading for
                    </th>
                    <th
                      className="px-3 py-2 font-medium"
                      title="Heading-for calls ÷ daily limit per number"
                    >
                      Needs
                    </th>
                    <th
                      className="px-3 py-2 font-medium"
                      title="Calls on this portfolio's numbers by every portfolio sharing them, against their daily limit"
                    >
                      Its numbers' load
                    </th>
                    <th className="px-3 py-2 font-medium" />
                  </tr>
                </thead>
                <tbody>
                  {!r.portfolios.length && (
                    <tr>
                      <td colSpan={8} className="px-3 py-6 text-center text-muted-foreground">
                        No live portfolios.
                      </td>
                    </tr>
                  )}
                  {r.portfolios.map((p) => (
                    <tr key={p.id} className="border-b">
                      <td className="px-3 py-2 font-medium">{p.name}</td>
                      {!isManager && <td className="px-3 py-2">{p.managerName ?? "—"}</td>}
                      <td className="px-3 py-2 tabular-nums">{p.numbers}</td>
                      <td className="px-3 py-2 tabular-nums">{fmt(p.calls)}</td>
                      <td className="px-3 py-2 tabular-nums">{fmt(p.projected)}</td>
                      <td className="px-3 py-2 tabular-nums">{p.needed || "—"}</td>
                      <td className="px-3 py-2 tabular-nums">
                        {p.numbers ? `${fmt(p.numbersLoad)} / ${fmt(p.numbersCapacity)}` : "—"}
                      </td>
                      <td className="px-3 py-2">
                        <span
                          className={`rounded px-2 py-0.5 text-xs font-medium ${VERDICT_STYLE[p.verdict]}`}
                        >
                          {VERDICT_LABEL[p.verdict]}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          </section>

          <section className="space-y-2">
            <h2 className="text-sm font-semibold">Numbers</h2>
            <Card className="overflow-x-auto p-0">
              <table className="w-full min-w-[820px] text-sm">
                <thead className="border-b bg-muted/40 text-left">
                  <tr>
                    <th className="px-3 py-2 font-medium">Number</th>
                    <th className="px-3 py-2 font-medium">Used for</th>
                    <th className="px-3 py-2 font-medium">Calls / daily limit</th>
                    <th className="px-3 py-2 font-medium">Portfolios</th>
                    <th className="px-3 py-2 font-medium">Calls by</th>
                  </tr>
                </thead>
                <tbody>
                  {r.numbers.map((n) => (
                    <tr key={n.id} className="border-b align-top">
                      <td className="px-3 py-2 font-mono text-xs whitespace-nowrap">
                        {formatNumber(n.number)}
                        {n.resting && <span className="ml-1 text-muted-foreground">· resting</span>}
                      </td>
                      <td className="px-3 py-2">
                        <Badge variant={n.ai ? "default" : n.manual ? "secondary" : "outline"}>
                          {usedFor(n)}
                        </Badge>
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <span
                          className={`mr-2 inline-block h-2 w-2 rounded-full ${DOT[n.level]}`}
                        />
                        <span className="tabular-nums">
                          {fmt(n.calls)} / {fmt(n.cap)}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-xs">
                        {n.manual || n.ai ? (
                          "—"
                        ) : n.portfolios.length ? (
                          n.portfolios.join(", ")
                        ) : (
                          <span className="text-amber-700">On no live portfolio</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-xs">
                        {n.byManager.length
                          ? n.byManager.map((b) => `${b.managerName} ${fmt(b.calls)}`).join(" · ")
                          : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          </section>

          {r.truncated && (
            <p className="text-sm text-amber-700">
              Only the first 50,000 calls of the day are counted.
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            A call counts under Manual Dial or Call Queue by the number it went out on (a number
            moved between them today counts under what it is now). A call belongs to the manager of
            its account's portfolio; a Manual Dial call with no account to the caller's manager.
            Numbers rotate by themselves — every call uses the allowed number with the fewest calls
            today — so a share is how much of the pool a team used, not numbers it owns.
            {hasAi &&
              " AI calls go out only on the numbers kept for the AI, which nobody else uses, and stop for the day once all of them reach their daily limit."}
            {isManager && " Other teams are shown together as “Rest of the company”."}
          </p>
        </>
      )}
    </div>
  );
}
