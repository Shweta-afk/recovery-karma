import { useCallback, useEffect, useRef, useState } from "react";
import { CalendarClock, Loader2, Pencil, Plus, Send, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { getAccessToken } from "@/lib/access-token";
import { errorText } from "@/lib/app-error";
import { useCompanyFeatures } from "@/lib/use-company-features";
import { listReportEmailLists, type ReportEmailList } from "@/lib/report-email.server";
import { listFeedbackPortfolios } from "@/lib/portfolio-feedback.server";
import { isLivePortfolio } from "@/lib/portfolio-live";
import {
  deleteReportSchedule,
  listReportSchedules,
  saveReportSchedule,
  sendReportScheduleNow,
} from "@/lib/report-schedule.server";
import {
  FEEDBACK_PERIOD_LABEL,
  WEEKDAY_SHORT,
  type FeedbackPeriod,
  type ReportSchedule,
  type ScheduleKind,
} from "@/lib/report-schedule";
import {
  MIS_SHEETS,
  MIS_SHEET_LABEL,
  SCHEDULE_SHEET_EVENT,
  SHEET_SCHEDULE_DEFAULT,
  type MisSheetKey,
} from "@/lib/collection-mis-email";

type Draft = Omit<ReportSchedule, "id" | "clientId" | "lastSentOn" | "lastResult"> & {
  id?: string;
  /** Screen only: "only the portfolios I pick" chosen (the server ignores it). */
  pick?: boolean;
};

const picking = (d: Draft) => d.pick ?? d.portfolioIds.length > 0;

const blank = (kind: ScheduleKind, listId: string): Draft =>
  kind === "mis"
    ? {
        kind,
        name: "Daily Collection MIS",
        listId,
        sheets: ["daily"],
        portfolioIds: [],
        period: "day",
        sendTime: "09:00",
        weekdays: [1, 2, 3, 4, 5, 6],
        reportDay: "yesterday",
        enabled: true,
      }
    : {
        // End of the working day: that day's feedback, one email per team.
        kind,
        name: "End-of-day Feedback Files",
        listId,
        sheets: [],
        portfolioIds: [],
        period: "day",
        sendTime: "20:00",
        weekdays: [1, 2, 3, 4, 5, 6],
        reportDay: "today",
        enabled: true,
      };

/** Scheduled emails. kind "mis" (Collection MIS page) needs "Collection MIS" and "Report
 *  emails"; kind "feedback" (Feedback File page, admins) needs "Report emails". */
export function ReportSchedulesCard({ kind = "mis" }: { kind?: ScheduleKind }) {
  const f = useCompanyFeatures();
  if (!f.reportEmails || (kind === "mis" && !f.misReports)) return null;
  return <Inner kind={kind} />;
}

function Inner({ kind }: { kind: ScheduleKind }) {
  const [schedules, setSchedules] = useState<ReportSchedule[]>([]);
  const [lists, setLists] = useState<ReportEmailList[]>([]);
  // Feedback schedules: live portfolios to pick from (closed ones are never offered).
  const [portfolios, setPortfolios] = useState<LivePortfolio[]>([]);
  const [ready, setReady] = useState(true);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const accessToken = await getAccessToken();
      const [s, l] = await Promise.all([
        listReportSchedules({ data: { accessToken, kind } }),
        listReportEmailLists({ data: { accessToken } }),
      ]);
      setSchedules(s.schedules);
      setReady(s.emailReady);
      setLists(l.lists);
      if (kind === "feedback") {
        const all = await listFeedbackPortfolios({ data: { accessToken } });
        setPortfolios(
          all
            .filter((p) => isLivePortfolio(p))
            .map((p) => ({ id: p.id, name: p.name, team: p.team_name ?? "No team" }))
            .sort((a, b) => a.team.localeCompare(b.team) || a.name.localeCompare(b.name)),
        );
      }
    } catch (e) {
      toast.error(errorText(e, "Could not load scheduled emails"));
    }
  }, [kind]);

  useEffect(() => {
    void load();
  }, [load]);

  // A sheet's "Schedule" button on the MIS page opens a new schedule for that sheet alone.
  const cardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (kind !== "mis") return;
    const open = (e: Event) => {
      const key = (e as CustomEvent<MisSheetKey>).detail;
      if (!(MIS_SHEETS as readonly string[]).includes(key)) return;
      if (!lists.length) {
        toast.error("Create a report email list first (Admin → Settings → Report email lists).");
        return;
      }
      setDraft({
        ...blank("mis", lists[0].id),
        name: MIS_SHEET_LABEL[key],
        sheets: [key],
        ...SHEET_SCHEDULE_DEFAULT[key],
      });
      cardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    };
    window.addEventListener(SCHEDULE_SHEET_EVENT, open);
    return () => window.removeEventListener(SCHEDULE_SHEET_EVENT, open);
  }, [lists, kind]);

  const listName = (id: string) => lists.find((l) => l.id === id)?.name ?? "—";

  const save = async () => {
    if (!draft) return;
    setBusy("save");
    try {
      await saveReportSchedule({ data: { accessToken: await getAccessToken(), ...draft } });
      setDraft(null);
      await load();
      toast.success("Schedule saved");
    } catch (e) {
      toast.error(errorText(e, "Could not save the schedule"));
    } finally {
      setBusy(null);
    }
  };

  const remove = async (s: ReportSchedule) => {
    if (!confirm(`Delete the schedule "${s.name}"?`)) return;
    try {
      await deleteReportSchedule({ data: { accessToken: await getAccessToken(), id: s.id } });
      await load();
    } catch (e) {
      toast.error(errorText(e, "Could not delete the schedule"));
    }
  };

  const sendNow = async (s: ReportSchedule) => {
    setBusy(s.id);
    try {
      const r = await sendReportScheduleNow({
        data: { accessToken: await getAccessToken(), id: s.id },
      });
      toast.success(`Sent: ${r.result}`);
      await load();
    } catch (e) {
      toast.error(errorText(e, "Could not send"));
    } finally {
      setBusy(null);
    }
  };

  const toggle = <T,>(arr: T[], v: T) =>
    arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v];

  return (
    <Card ref={cardRef}>
      <CardHeader className="border-b border-border pb-3">
        <CardTitle className="text-sm font-semibold flex items-center gap-2">
          <CalendarClock className="h-4 w-4 text-primary" /> Scheduled emails
        </CardTitle>
        <p className="text-xs text-muted-foreground mt-0.5">
          {kind === "mis"
            ? "The MIS emailed automatically at a set time (IST) to one of your report email lists — the sheets in the email body and attached as Excel. Every team in the company is included."
            : "Feedback Files emailed automatically at a set time (IST) to one of your report email lists — one email per team, with a Feedback File for each of the team's open portfolios attached. Recording links are never included."}
        </p>
      </CardHeader>
      <CardContent className="pt-4 space-y-3 text-sm">
        {!ready && (
          <p className="text-xs text-amber-600">
            Email sending isn't switched on for SamvadX yet, so nothing will go out until it is.
          </p>
        )}
        {!lists.length && (
          <p className="text-xs text-muted-foreground">
            Create a report email list first (Admin → Settings → Report email lists).
          </p>
        )}
        {schedules.map((s) => (
          <div
            key={s.id}
            className="flex flex-wrap items-start justify-between gap-3 rounded-md border border-border p-3"
          >
            <div className="min-w-0 space-y-0.5">
              <p className="font-medium">
                {s.name}{" "}
                {!s.enabled && (
                  <span className="text-xs font-normal text-muted-foreground">(paused)</span>
                )}
              </p>
              <p className="text-xs text-muted-foreground">
                {s.sendTime} IST · {s.weekdays.map((d) => WEEKDAY_SHORT[d]).join(", ")} · to{" "}
                {listName(s.listId)} · {kind === "mis" ? "MIS" : "feedback"} for{" "}
                {s.reportDay === "yesterday" ? "the day before" : "that day so far"}
              </p>
              <p className="text-xs text-muted-foreground">
                {kind === "mis"
                  ? s.sheets.map((k) => MIS_SHEET_LABEL[k]).join(" · ")
                  : `${
                      s.portfolioIds.length
                        ? `One email · ${s.portfolioIds
                            .map(
                              (id) =>
                                portfolios.find((p) => p.id === id)?.name ?? "closed portfolio",
                            )
                            .join(", ")}`
                        : "One email per team, every live portfolio"
                    } · ${FEEDBACK_PERIOD_LABEL[s.period]}`}
              </p>
              {s.lastResult && (
                <p className="text-xs text-muted-foreground">
                  Last: {s.lastSentOn} — {s.lastResult}
                </p>
              )}
            </div>
            <div className="flex gap-1 shrink-0">
              <Button
                size="sm"
                variant="outline"
                className="gap-1"
                disabled={busy === s.id}
                onClick={() => sendNow(s)}
              >
                {busy === s.id ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}{" "}
                Send now
              </Button>
              <Button
                size="icon"
                variant="ghost"
                aria-label="Edit"
                onClick={() => setDraft({ ...s })}
              >
                <Pencil className="h-4 w-4" />
              </Button>
              <Button size="icon" variant="ghost" aria-label="Delete" onClick={() => remove(s)}>
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          </div>
        ))}

        {draft ? (
          <div className="space-y-3 rounded-md border border-border p-3">
            <Input
              value={draft.name}
              maxLength={80}
              placeholder="Name, e.g. Morning MIS"
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
            <div className="flex flex-wrap items-center gap-3">
              <label className="text-xs text-muted-foreground">
                Send to{" "}
                <select
                  className="ml-1 rounded-md border border-input bg-background px-2 py-1 text-sm"
                  value={draft.listId}
                  onChange={(e) => setDraft({ ...draft, listId: e.target.value })}
                >
                  {lists.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name} ({l.emails.length})
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs text-muted-foreground">
                At{" "}
                <Input
                  type="time"
                  className="ml-1 inline-block h-8 w-28"
                  value={draft.sendTime}
                  onChange={(e) =>
                    e.target.value && setDraft({ ...draft, sendTime: e.target.value })
                  }
                />{" "}
                IST
              </label>
              <label className="text-xs text-muted-foreground">
                {kind === "mis" ? "MIS" : "Feedback"} for{" "}
                <select
                  className="ml-1 rounded-md border border-input bg-background px-2 py-1 text-sm"
                  value={draft.reportDay}
                  onChange={(e) =>
                    setDraft({ ...draft, reportDay: e.target.value as Draft["reportDay"] })
                  }
                >
                  <option value="yesterday">the day before (morning send)</option>
                  <option value="today">that day so far (evening send)</option>
                </select>
              </label>
              {kind === "feedback" && (
                <label className="text-xs text-muted-foreground">
                  Covering{" "}
                  <select
                    className="ml-1 rounded-md border border-input bg-background px-2 py-1 text-sm"
                    value={draft.period}
                    onChange={(e) =>
                      setDraft({ ...draft, period: e.target.value as FeedbackPeriod })
                    }
                  >
                    {(["day", "month", "all"] as FeedbackPeriod[]).map((p) => (
                      <option key={p} value={p}>
                        {FEEDBACK_PERIOD_LABEL[p]}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            <div className="flex flex-wrap gap-1">
              {WEEKDAY_SHORT.map((d, i) => (
                <Button
                  key={d}
                  size="sm"
                  variant={draft.weekdays.includes(i) ? "default" : "outline"}
                  className="h-7 px-2 text-xs"
                  onClick={() => setDraft({ ...draft, weekdays: toggle(draft.weekdays, i) })}
                >
                  {d}
                </Button>
              ))}
            </div>
            {kind === "feedback" && (
              <PortfolioPicker
                portfolios={portfolios}
                value={draft.portfolioIds}
                pick={picking(draft)}
                onChange={(portfolioIds, pick) => setDraft({ ...draft, portfolioIds, pick })}
              />
            )}
            {kind === "mis" && (
              <div className="space-y-1">
                {MIS_SHEETS.map((k: MisSheetKey) => (
                  <label key={k} className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={draft.sheets.includes(k)}
                      onChange={() => setDraft({ ...draft, sheets: toggle(draft.sheets, k) })}
                    />
                    {MIS_SHEET_LABEL[k]}
                  </label>
                ))}
              </div>
            )}
            <label className="flex items-center gap-2 text-xs">
              <Switch
                checked={draft.enabled}
                onCheckedChange={(v) => setDraft({ ...draft, enabled: v })}
              />
              Active
            </label>
            <div className="flex gap-2">
              <Button
                size="sm"
                disabled={
                  busy === "save" ||
                  !draft.name.trim() ||
                  !draft.listId ||
                  (kind === "mis" && !draft.sheets.length) ||
                  !draft.weekdays.length ||
                  (kind === "feedback" && picking(draft) && !draft.portfolioIds.length)
                }
                onClick={save}
              >
                {busy === "save" && <Loader2 className="h-4 w-4 animate-spin mr-1" />} Save schedule
              </Button>
              <Button size="sm" variant="outline" onClick={() => setDraft(null)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <Button
            size="sm"
            variant="outline"
            className="gap-2"
            disabled={!lists.length}
            onClick={() => setDraft(blank(kind, lists[0]?.id ?? ""))}
          >
            <Plus className="h-4 w-4" /> New schedule
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

interface LivePortfolio {
  id: string;
  name: string;
  team: string;
}

/** Every team (one email each) or just the ticked portfolios (one email). Live portfolios only. */
function PortfolioPicker({
  portfolios,
  value,
  pick: chosenMode,
  onChange,
}: {
  portfolios: LivePortfolio[];
  value: string[];
  pick: boolean;
  onChange: (ids: string[], pick: boolean) => void;
}) {
  const teams = [...new Set(portfolios.map((p) => p.team))];
  const toggle = (id: string) =>
    onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id], true);
  return (
    <div className="space-y-2 rounded-md border border-border p-2">
      <p className="text-xs font-medium">Which portfolios</p>
      <label className="flex items-center gap-2 text-xs">
        <input type="radio" checked={!chosenMode} onChange={() => onChange([], false)} />
        Every live portfolio — one email per team
      </label>
      <label className="flex items-center gap-2 text-xs">
        <input type="radio" checked={chosenMode} onChange={() => onChange(value, true)} />
        Only the portfolios I pick — one email with just those (e.g. AU portfolios to the AU list)
      </label>
      {chosenMode && (
        <div className="max-h-56 space-y-2 overflow-y-auto pl-5">
          {!portfolios.length && (
            <p className="text-xs text-muted-foreground">No live portfolios.</p>
          )}
          {teams.map((t) => (
            <div key={t}>
              <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                {t}
              </p>
              {portfolios
                .filter((p) => p.team === t)
                .map((p) => (
                  <label key={p.id} className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={value.includes(p.id)}
                      onChange={() => toggle(p.id)}
                    />
                    {p.name}
                  </label>
                ))}
            </div>
          ))}
          <p className="text-xs text-muted-foreground">
            {value.length ? `${value.length} picked` : "Tick at least one portfolio"}
          </p>
        </div>
      )}
    </div>
  );
}
