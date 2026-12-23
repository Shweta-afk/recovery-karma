// Admin → AI Calling (user, 2026-12-23): the company's own controls over the AI. SamvadX switches AI
// calling on for the company; the admin pauses it, sets its hours and picks the portfolios.
import { useCallback, useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { getAccessToken } from "@/lib/access-token";
import { errorText } from "@/lib/app-error";
import { AI_HOURS, hoursProblem, lenderNameProblem } from "@/lib/ai-agent/settings";
import {
  getAiAdminView,
  setAiCompanyRules,
  setAiPortfolio,
  type AiAdminView as View,
  type AiPortfolioRow,
} from "@/lib/ai-settings-actions.server";

const n = (v: number) => v.toLocaleString("en-IN");

export function AiAdminView() {
  const [view, setView] = useState<View | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setView(await getAiAdminView({ data: { accessToken: await getAccessToken() } }));
      setFailed(null);
    } catch (e) {
      setFailed(errorText(e, "Could not load AI calling."));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (failed)
    return (
      <div className="space-y-2">
        <p className="text-sm text-muted-foreground">{failed}</p>
        <Button size="sm" variant="outline" onClick={() => void load()}>
          Try again
        </Button>
      </div>
    );
  if (!view) return <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />;
  const { settings: s, usage: u } = view;
  const stats: [string, string][] = [
    ["Calls today", n(u.callsToday)],
    ["Calls this month", n(u.callsMonth)],
    ["Picked up this month", n(u.talkedMonth)],
    [
      "AI minutes this month",
      s.monthlyMinutes ? `${n(u.minutesMonth)} of ${n(s.monthlyMinutes)}` : n(u.minutesMonth),
    ],
  ];

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">AI Calling</h1>
        <p className="text-sm text-muted-foreground">
          Choose where the AI may call. Managers then start it from Call Queue, AI Queue, for the
          portfolios they manage. Your company has {s.maxCalls} AI{" "}
          {s.maxCalls === 1 ? "agent" : "agents"}, each on one call at a time.
        </p>
      </div>
      <Card
        className={
          view.hold
            ? "border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-sm"
            : "border-emerald-500/40 bg-emerald-500/10 px-4 py-2.5 text-sm"
        }
      >
        {view.hold
          ? `Not calling now: ${view.hold} Waiting accounts keep their place.`
          : "The AI can call now."}
      </Card>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {stats.map(([label, value]) => (
          <Card key={label} className="px-4 py-3">
            <p className="text-xs text-muted-foreground">{label}</p>
            <p className="text-xl font-semibold tabular-nums">{value}</p>
          </Card>
        ))}
      </div>
      <Rules
        key={`${s.paused} ${s.windowStart} ${s.windowEnd} ${s.offerSettlement}`}
        view={view}
        onSaved={load}
      />
      <Card className="p-4">
        <h2 className="font-semibold">Portfolios</h2>
        <p className="mb-2 text-sm text-muted-foreground">
          The AI only calls accounts in portfolios switched on here, and tells the borrower it is
          calling on behalf of the lender you type. Each portfolio&apos;s manager can change both
          from the portfolio&apos;s own page.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                <th className="py-2 pr-3">AI calls</th>
                <th className="pr-3">Portfolio</th>
                <th className="pr-3">Manager</th>
                <th className="pr-3">Lender name the AI says</th>
                <th className="pr-3">Give to an agent automatically</th>
                <th className="pr-3">Waiting</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {view.portfolios.map((p) => (
                <PortfolioRow
                  key={`${p.id} ${p.on} ${p.bankName} ${p.autoAssign}`}
                  row={p}
                  onSaved={load}
                />
              ))}
            </tbody>
          </table>
          {!view.portfolios.length && (
            <p className="py-3 text-sm text-muted-foreground">You have no open portfolios.</p>
          )}
        </div>
      </Card>
      <p className="text-sm text-muted-foreground">
        The numbers the AI calls from, and how many calls a day each may make, are in{" "}
        <Link to="/admin/settings" className="underline">
          System Settings, Calling numbers
        </Link>
        .
      </p>
    </div>
  );
}

function Rules({ view, onSaved }: { view: View; onSaved: () => Promise<void> }) {
  const s = view.settings;
  const [start, setStart] = useState(s.windowStart);
  const [end, setEnd] = useState(s.windowEnd);
  const [busy, setBusy] = useState(false);
  const save = async (change: { paused?: boolean; offerSettlement?: boolean; hours?: boolean }) => {
    // A switch saves only itself: hours typed but not saved stay as they were.
    const windowStart = change.hours ? start : s.windowStart;
    const windowEnd = change.hours ? end : s.windowEnd;
    const problem = hoursProblem(windowStart, windowEnd);
    if (problem) {
      toast.error(problem);
      return;
    }
    setBusy(true);
    try {
      await setAiCompanyRules({
        data: {
          accessToken: await getAccessToken(),
          paused: change.paused ?? s.paused,
          offerSettlement: change.offerSettlement ?? s.offerSettlement,
          windowStart,
          windowEnd,
        },
      });
      toast.success("Saved.");
      await onSaved();
    } catch (e) {
      toast.error(errorText(e, "Could not save."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="space-y-4 p-4">
      <label className="flex items-start justify-between gap-4">
        <span>
          <span className="block text-sm font-medium">Pause all AI calls</span>
          <span className="block text-xs text-muted-foreground">
            No new calls start; one already going finishes. Waiting accounts keep their place.
          </span>
        </span>
        <Switch
          checked={s.paused}
          disabled={busy}
          onCheckedChange={(v) => void save({ paused: v })}
        />
      </label>
      <label className="flex items-start justify-between gap-4">
        <span>
          <span className="block text-sm font-medium">The AI may name a settlement amount</span>
          <span className="block text-xs text-muted-foreground">
            Only the amount in your bank file, and a manager still approves it. Off = it notes the
            borrower&apos;s amount for your team.
          </span>
        </span>
        <Switch
          checked={s.offerSettlement}
          disabled={busy}
          onCheckedChange={(v) => void save({ offerSettlement: v })}
        />
      </label>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium">Calling hours</p>
          <p className="text-xs text-muted-foreground">Between 8 am and 8 pm.</p>
        </div>
        <div className="flex items-center gap-2 text-sm">
          <Input
            type="time"
            className="h-8 w-28"
            min={AI_HOURS.start}
            max={AI_HOURS.end}
            value={start}
            onChange={(e) => setStart(e.target.value)}
            aria-label="AI calls start"
          />
          to
          <Input
            type="time"
            className="h-8 w-28"
            min={AI_HOURS.start}
            max={AI_HOURS.end}
            value={end}
            onChange={(e) => setEnd(e.target.value)}
            aria-label="AI calls end"
          />
          <Button
            size="sm"
            disabled={busy || (start === s.windowStart && end === s.windowEnd)}
            onClick={() => void save({ hours: true })}
          >
            Save
          </Button>
        </div>
      </div>
    </Card>
  );
}

function PortfolioRow({ row: p, onSaved }: { row: AiPortfolioRow; onSaved: () => Promise<void> }) {
  const [bank, setBank] = useState(p.bankName);
  const [busy, setBusy] = useState(false);
  const save = async (on: boolean, autoAssign = p.autoAssign) => {
    const problem = on ? lenderNameProblem(bank) : null;
    if (problem) {
      toast.error(problem);
      return;
    }
    if (
      on &&
      !p.on &&
      !window.confirm(
        `Let the AI call real borrowers in "${p.name}" on behalf of ${bank.trim()}? Nobody is called until a manager starts it.`,
      )
    )
      return;
    if (
      !on &&
      p.waiting > 0 &&
      !window.confirm(`${p.waiting} accounts are waiting for the AI. Take them off its list?`)
    )
      return;
    setBusy(true);
    try {
      await setAiPortfolio({
        data: {
          accessToken: await getAccessToken(),
          portfolioId: p.id,
          on,
          bankName: bank.trim(),
          autoAssign,
        },
      });
      toast.success(on === p.on ? "Saved." : `AI calls ${on ? "on" : "off"} for ${p.name}`);
      await onSaved();
    } catch (e) {
      toast.error(errorText(e, "Could not save."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <tr className="border-t border-border">
      <td className="py-2 pr-3">
        <Switch
          checked={p.on}
          disabled={busy}
          onCheckedChange={(v) => void save(v)}
          aria-label={`AI calls for ${p.name}`}
        />
      </td>
      <td className="pr-3 font-medium">{p.name}</td>
      <td className="pr-3">{p.manager ?? "—"}</td>
      <td className="py-1.5 pr-3">
        <Input
          className="h-8 w-48"
          value={bank}
          maxLength={60}
          placeholder={p.lender ? `File says: ${p.lender}` : "The lender's name"}
          onChange={(e) => setBank(e.target.value)}
          aria-label={`Lender name for ${p.name}`}
        />
      </td>
      <td className="pr-3">
        <Switch
          checked={p.autoAssign}
          disabled={busy || !p.on}
          onCheckedChange={(v) => void save(true, v)}
          aria-label={`Give ${p.name} accounts to an agent automatically`}
        />
      </td>
      <td className="pr-3 tabular-nums">{p.on ? n(p.waiting) : "—"}</td>
      <td>
        {p.on && bank.trim() !== p.bankName && (
          <Button size="sm" disabled={busy} onClick={() => void save(true)}>
            Save
          </Button>
        )}
      </td>
    </tr>
  );
}
