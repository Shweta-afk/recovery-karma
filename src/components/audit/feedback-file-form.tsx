// Pick a portfolio and a period, get the banker's feedback file. Used by managers and auditors.
import { useEffect, useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { DateRangeFilter } from "@/components/date-range-filter";
import { EMPTY_RANGE, type DateRange } from "@/lib/date-filter";
import { errorText } from "@/lib/app-error";
import { getAccessToken } from "@/lib/access-token";
import { downloadXlsx } from "@/lib/xlsx-export";
import { EmailReportButton } from "@/components/report-email";
import { istDayKeyDaysAgo } from "@/lib/call-audit";
import { buildFeedbackSheets } from "@/lib/portfolio-feedback";
import { isLivePortfolio } from "@/lib/portfolio-live";
import { getPortfolioFeedbackData, listFeedbackPortfolios } from "@/lib/portfolio-feedback.server";

type PortfolioOption = Awaited<ReturnType<typeof listFeedbackPortfolios>>[number];

const PRESETS = [
  { label: "Today", days: 0 },
  { label: "Last 5 days", days: 4 },
  { label: "Last 7 days", days: 6 },
  { label: "Last 30 days", days: 29 },
];

const safeName = (s: string) => s.replace(/[^\w-]+/g, "_").slice(0, 60);

/** `fixedPortfolioId`: the form for one portfolio (Portfolio Overview, where a CLOSED portfolio's
 *  file is downloaded) — no pickers. Without it the picker lists open portfolios only
 *  (user, 2026-11-29: closed ones belong on Portfolio Overview). */
export function FeedbackFileForm({ fixedPortfolioId }: { fixedPortfolioId?: string } = {}) {
  const [portfolios, setPortfolios] = useState<PortfolioOption[] | null>(null);
  const [portfolioId, setPortfolioId] = useState(fixedPortfolioId ?? "");
  const [team, setTeam] = useState("all");
  // Everything by default: a banker can ask for the full history any day.
  const [range, setRange] = useState<DateRange>(EMPTY_RANGE);
  const [includeNoActivity, setIncludeNoActivity] = useState(true);
  const [includeLinks, setIncludeLinks] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    getAccessToken()
      .then((accessToken) => listFeedbackPortfolios({ data: { accessToken } }))
      .then(setPortfolios)
      .catch((e) => {
        setPortfolios([]);
        toast.error(errorText(e, "Could not load portfolios"));
      });
  }, []);

  const today = istDayKeyDaysAgo(0);
  const teams = [
    ...new Map(
      (portfolios ?? [])
        .filter((p) => p.team_id)
        .map((p) => [p.team_id as string, p.team_name ?? "Unnamed team"]),
    ).entries(),
  ];
  // Live portfolios only (user, 2026-11-28): closed or past their end date are not offered.
  const shown = (portfolios ?? []).filter(
    (p) =>
      isLivePortfolio(p) && (team === "all" || (team === "none" ? !p.team_id : p.team_id === team)),
  );

  const allTime = !range.from && !range.to;
  // The date picker can hold a backwards range mid-entry; read it the right way round.
  const swapped = !!range.from && !!range.to && range.from > range.to;
  const from = swapped ? range.to : range.from;
  const to = swapped ? range.from : range.to;

  const download = async () => {
    if (!portfolioId) return;
    setBusy(true);
    try {
      const data = await getPortfolioFeedbackData({
        data: {
          accessToken: await getAccessToken(),
          portfolioId,
          from: from || undefined,
          to: to || undefined,
          includeRecordingLinks: includeLinks,
        },
      });
      const sheets = buildFeedbackSheets(
        {
          portfolioName: data.portfolioName,
          lenderName: data.lenderName,
          debtors: data.debtors,
          calls: data.calls,
          earlierPtps: data.earlierPtps,
          payments: data.payments,
          settlements: data.settlements,
          disputes: data.disputes,
          messages: data.messages,
          retentions: data.retentions,
          reminders: data.reminders,
          agentNames: new Map(data.agentNames.map((a) => [a.id, a.name])),
          from,
          to,
          recordingLinks: new Map(Object.entries(data.recordingLinks)),
          includeNoActivity,
        },
        today,
      );
      await downloadXlsx(
        `feedback-${safeName(data.portfolioName)}-${allTime ? "all-time" : `${from || "start"}_to_${to || today}`}.xlsx`,
        sheets,
      );
      toast.success(`Feedback file ready: ${sheets[0].rows.length} loans`);
    } catch (e) {
      toast.error(errorText(e, "Could not build the feedback file"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="space-y-4 p-5">
      {!fixedPortfolioId && teams.length > 1 && (
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-foreground">Team</label>
          <Select
            value={team}
            onValueChange={(v) => {
              setTeam(v);
              setPortfolioId("");
            }}
          >
            <SelectTrigger className="h-9 max-w-md text-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All teams</SelectItem>
              {teams.map(([id, name]) => (
                <SelectItem key={id} value={id}>
                  {name}
                </SelectItem>
              ))}
              <SelectItem value="none">No team</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}

      {!fixedPortfolioId && (
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-foreground">Portfolio</label>
          <Select value={portfolioId} onValueChange={setPortfolioId}>
            <SelectTrigger className="h-9 max-w-md text-sm">
              <SelectValue placeholder={portfolios ? "Choose a portfolio" : "Loading…"} />
            </SelectTrigger>
            <SelectContent>
              {shown.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.name}
                  {p.team_name ? ` · ${p.team_name}` : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {portfolios && shown.length === 0 && (
            <p className="text-xs text-muted-foreground">No open portfolios.</p>
          )}
          <p className="text-[11px] text-muted-foreground">
            Closed portfolios: open the portfolio on Portfolio Overview and use its Feedback file
            button.
          </p>
        </div>
      )}

      <div className="space-y-1.5">
        <label className="text-xs font-medium text-foreground">Period</label>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant={allTime ? "default" : "outline"}
            className="h-8 text-xs"
            onClick={() => setRange(EMPTY_RANGE)}
          >
            All feedback
          </Button>
          {PRESETS.map((p) => (
            <Button
              key={p.label}
              type="button"
              size="sm"
              variant="outline"
              className="h-8 text-xs"
              onClick={() => setRange({ from: istDayKeyDaysAgo(p.days), to: today })}
            >
              {p.label}
            </Button>
          ))}
          <DateRangeFilter value={range} onChange={setRange} />
        </div>
      </div>

      <div className="space-y-2">
        <label className="flex items-center gap-2 text-xs text-foreground">
          <Checkbox
            checked={includeNoActivity}
            onCheckedChange={(on) => setIncludeNoActivity(!!on)}
          />
          Include loans with no calls in this period
        </label>
        <label className="flex items-start gap-2 text-xs text-foreground">
          <Checkbox
            checked={includeLinks}
            onCheckedChange={(on) => setIncludeLinks(!!on)}
            className="mt-0.5"
          />
          <span>
            Include call recording links
            <span className="block text-muted-foreground">
              Anyone holding the file can play these calls for 7 days, without signing in.
            </span>
          </span>
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={!portfolioId || busy} onClick={download} className="gap-2">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
          {busy ? "Building file…" : "Download feedback file"}
        </Button>
        <EmailReportButton />
      </div>
    </Card>
  );
}
