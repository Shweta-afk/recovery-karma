// Manager → Call Queue → AI Queue → "Campaigns" (user, 2026-12-23): scheduled AI calls, how far each
// has got, and pause / change / stop. Made from the Queue view, whose filters choose the accounts.
import { useCallback, useEffect, useState } from "react";
import { CalendarClock, Loader2, Pause, Pencil, Play, Square } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  AiCampaignForm,
  newPlan,
  type CampaignCompany,
} from "@/components/ai-calls/ai-campaign-form";
import {
  createAiCampaign,
  getAiCampaigns,
  setAiCampaignStatus,
  updateAiCampaign,
  type AiCampaign,
  type AiCampaignsView,
} from "@/lib/ai-campaign-actions.server";
import {
  dayWords,
  planWords,
  timeWords,
  type CampaignPhase,
  type CampaignPlan,
} from "@/lib/ai-agent/campaign-rules";
import { getAccessToken } from "@/lib/access-token";
import { errorText } from "@/lib/app-error";
import { formatINR } from "@/lib/mock-debtors";
import { cn } from "@/lib/utils";

const PHASE: Record<CampaignPhase, [string, string]> = {
  calling: ["Calling now", "border-success/40 bg-success/10 text-success"],
  scheduled: ["Scheduled", "border-blue-500/40 bg-blue-500/10 text-blue-500"],
  between: ["Waiting for its hours", "border-blue-500/40 bg-blue-500/10 text-blue-500"],
  paused: ["Paused", "border-amber-500/40 bg-amber-500/10 text-amber-600"],
  stopped: ["Stopped", "border-border bg-muted text-muted-foreground"],
  done: ["Finished", "border-border bg-muted text-muted-foreground"],
};

/** "Schedule" beside "AI call all shown": the accounts are read when it is pressed, then fixed. */
export function ScheduleCampaign({
  portfolio,
  accounts,
  onClose,
  onSaved,
}: {
  portfolio: { id: string; name: string; isTest: boolean };
  accounts: string[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [company, setCompany] = useState<CampaignCompany | null>(null);
  useEffect(() => {
    let on = true;
    void (async () => {
      try {
        const v = await getAiCampaigns({ data: { accessToken: await getAccessToken() } });
        if (on) setCompany(v);
      } catch (e) {
        toast.error(errorText(e, "Could not open the schedule"));
        if (on) onClose();
      }
    })();
    return () => {
      on = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it opens
  }, []);
  if (!company) return null;
  const plan = newPlan(company);
  const save = async (name: string, plan: CampaignPlan) => {
    try {
      const r = await createAiCampaign({
        data: {
          accessToken: await getAccessToken(),
          portfolioId: portfolio.id,
          name,
          plan,
          debtorIds: accounts,
        },
      });
      toast.success(
        `Campaign scheduled for ${r.accounts} ${r.accounts === 1 ? "account" : "accounts"}.`,
      );
      onSaved();
      return true;
    } catch (e) {
      toast.error(errorText(e, "Could not save the campaign"));
      return false;
    }
  };
  return (
    <AiCampaignForm
      title="Schedule AI calls"
      portfolio={portfolio}
      accounts={accounts.length}
      company={company}
      initial={{ name: `AI calls from ${dayWords(plan.startDate)}`, plan }}
      saveLabel="Schedule"
      onSave={save}
      onClose={onClose}
    />
  );
}

export function AiCampaigns({
  portfolioId,
  waitingWhy,
  onNew,
}: {
  portfolioId: string;
  /** Why the AI isn't calling at all now, or null. */
  waitingWhy: string | null;
  onNew: () => void;
}) {
  const [view, setView] = useState<AiCampaignsView | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<AiCampaign | null>(null);

  const load = useCallback(async () => {
    try {
      setView(await getAiCampaigns({ data: { accessToken: await getAccessToken() } }));
      setFailed(null);
    } catch (e) {
      setFailed(errorText(e, "Could not load the campaigns"));
    }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 30_000);
    return () => clearInterval(t);
  }, [load]);

  const change = async (c: AiCampaign, to: "pause" | "resume" | "stop") => {
    if (
      to === "stop" &&
      !window.confirm(
        `Stop "${c.name}" for good? ${c.left} ${c.left === 1 ? "account" : "accounts"} won't be called. To carry on later, use Pause instead.`,
      )
    )
      return;
    setBusy(c.id);
    try {
      await setAiCampaignStatus({ data: { accessToken: await getAccessToken(), id: c.id, to } });
    } catch (e) {
      toast.error(errorText(e, "Could not change the campaign"));
    }
    await load();
    setBusy(null);
  };
  const saveEdit = async (name: string, plan: CampaignPlan) => {
    try {
      await updateAiCampaign({
        data: { accessToken: await getAccessToken(), id: editing!.id, name, plan },
      });
      toast.success("Campaign changed.");
      await load();
      return true;
    } catch (e) {
      toast.error(errorText(e, "Could not save the campaign"));
      return false;
    }
  };

  const shown = view?.campaigns.filter((c) => c.portfolioId === portfolioId) ?? [];
  if (!view)
    return failed ? (
      <Card className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
        {failed}
        <Button size="sm" variant="outline" onClick={() => void load()}>
          Try again
        </Button>
      </Card>
    ) : (
      <div className="flex items-center gap-2 px-1 py-6 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading campaigns
      </div>
    );
  return (
    <section className="space-y-3" aria-label="AI call campaigns">
      {failed && <p className="text-xs text-amber-600">{failed}. Showing the last figures.</p>}
      {waitingWhy && shown.some((c) => c.phase === "calling") && (
        <Card className="border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-sm">
          {waitingWhy} Campaigns carry on after that.
        </Card>
      )}
      {!shown.length ? (
        <Card className="flex flex-col items-start gap-3 px-4 py-5 text-sm">
          <div className="flex items-center gap-2 font-medium">
            <CalendarClock className="h-4 w-4" /> No campaigns for this portfolio yet
          </div>
          <p className="text-muted-foreground">
            In the queue, filter or tick the accounts you want, then press Schedule.
          </p>
          <Button size="sm" onClick={onNew}>
            Choose accounts
          </Button>
        </Card>
      ) : (
        shown.map((c) => (
          <CampaignCard
            key={c.id}
            c={c}
            busy={busy === c.id}
            onChange={(to) => void change(c, to)}
            onEdit={() => setEditing(c)}
          />
        ))
      )}
      {editing && (
        <AiCampaignForm
          title="Change campaign"
          portfolio={{ name: editing.portfolioName, isTest: false }}
          accounts={editing.left}
          company={view}
          initial={{ name: editing.name, plan: editing.plan }}
          saveLabel="Save"
          onSave={saveEdit}
          onClose={() => setEditing(null)}
        />
      )}
    </section>
  );
}

export function CampaignCard({
  c,
  busy,
  onChange,
  onEdit,
}: {
  c: AiCampaign;
  busy: boolean;
  onChange: (to: "pause" | "resume" | "stop") => void;
  onEdit: () => void;
}) {
  const [label, look] = PHASE[c.phase];
  const over = c.phase === "stopped" || c.phase === "done";
  const finished = c.accounts - c.left;
  const percent = c.accounts ? Math.round((finished / c.accounts) * 100) : 0;
  const figures = [
    [c.called.toLocaleString("en-IN"), "accounts called", `${c.calls} calls`],
    [c.talked.toLocaleString("en-IN"), "conversations", ""],
    [
      c.promised.toLocaleString("en-IN"),
      "promised to pay",
      c.promisedAmount ? formatINR(c.promisedAmount) : "",
    ],
    [
      c.left.toLocaleString("en-IN"),
      over ? "not finished" : "still to work",
      c.gone ? `${c.gone} paid or closed before a call` : "",
    ],
  ];
  return (
    <Card className="space-y-3 px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="break-words text-sm font-semibold">{c.name}</span>
            <Badge variant="outline" className={cn("text-xs", look)}>
              {label}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            {planWords(c.plan)} ·{" "}
            {c.plan.maxTries === 1 ? "one call each" : `up to ${c.plan.maxTries} calls each`}
            {c.createdBy && ` · by ${c.createdBy}`}
          </p>
          {c.next && (
            <p className="text-xs">
              Next: {dayWords(c.next.day)}, {timeWords(c.next.time)}
            </p>
          )}
          {c.note && c.phase !== "calling" && (
            <p className="text-xs text-muted-foreground">{c.note}</p>
          )}
        </div>
        {!over && (
          <div className="flex flex-wrap items-center gap-1.5">
            {busy && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
            {c.phase === "paused" ? (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => onChange("resume")}
              >
                <Play className="mr-1 h-3.5 w-3.5" /> Resume
              </Button>
            ) : (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => onChange("pause")}>
                <Pause className="mr-1 h-3.5 w-3.5" /> Pause
              </Button>
            )}
            <Button size="sm" variant="outline" disabled={busy} onClick={onEdit}>
              <Pencil className="mr-1 h-3.5 w-3.5" /> Change
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => onChange("stop")}>
              <Square className="mr-1 h-3.5 w-3.5" /> Stop
            </Button>
          </div>
        )}
      </div>
      <div
        className="h-1.5 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-label="Accounts finished"
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div className="h-full bg-success" style={{ width: `${percent}%` }} />
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {figures.map(([value, what, sub]) => (
          <div key={what}>
            <div className="text-lg font-bold tabular-nums">{value}</div>
            <div className="text-xs">{what}</div>
            {sub && <div className="text-[11px] text-muted-foreground">{sub}</div>}
          </div>
        ))}
      </div>
    </Card>
  );
}
