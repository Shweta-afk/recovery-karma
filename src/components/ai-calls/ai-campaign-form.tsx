// The form for a scheduled AI call campaign: name, days, hours, how many calls. Used for a new one
// (Call Queue's accounts, "Schedule") and to change one. Rules in lib/ai-agent/campaign-rules.ts.
import { useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  fits,
  planProblem,
  planWords,
  RETRY_GAP_HOURS,
  type CampaignPlan,
} from "@/lib/ai-agent/campaign-rules";
import { istParts } from "@/lib/report-schedule";
import { cn } from "@/lib/utils";

const WEEK = [
  [1, "Mon"],
  [2, "Tue"],
  [3, "Wed"],
  [4, "Thu"],
  [5, "Fri"],
  [6, "Sat"],
  [0, "Sun"],
] as const;

export interface CampaignCompany {
  aiAgents: number;
  windowStart: string;
  windowEnd: string;
}

/** Tomorrow for a week, Monday to Saturday, 10 am to 6 pm within the company's hours. */
export function newPlan(company: CampaignCompany, now = new Date()): CampaignPlan {
  const day = (n: number) => istParts(new Date(now.getTime() + n * 86_400_000)).day;
  const inside = company.windowStart < "18:00" && company.windowEnd > "10:00";
  return {
    startDate: day(1),
    endDate: day(7),
    weekdays: [1, 2, 3, 4, 5, 6],
    windowStart: inside && company.windowStart < "10:00" ? "10:00" : company.windowStart,
    windowEnd: inside && company.windowEnd > "18:00" ? "18:00" : company.windowEnd,
    maxTries: 3,
    triesPerDay: 1,
  };
}

function Field({ label, id, children }: { label: string; id: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-xs">
        {label}
      </Label>
      {children}
    </div>
  );
}

export function AiCampaignForm({
  title,
  portfolio,
  accounts,
  company,
  initial,
  saveLabel,
  onSave,
  onClose,
}: {
  title: string;
  portfolio: { name: string; isTest: boolean };
  /** How many accounts it still has to call. */
  accounts: number;
  company: CampaignCompany;
  initial: { name: string; plan: CampaignPlan };
  saveLabel: string;
  /** Resolves true when saved; the form then closes. */
  onSave: (name: string, plan: CampaignPlan) => Promise<boolean>;
  onClose: () => void;
}) {
  const [name, setName] = useState(initial.name);
  const [plan, setPlan] = useState(initial.plan);
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<CampaignPlan>) => setPlan((x) => ({ ...x, ...p }));
  const now = new Date();
  const problem = planProblem(plan, now, company) ?? (name.trim() ? null : "Give it a name.");
  const time = problem ? null : fits(plan, accounts, company.aiAgents, now);
  const save = async () => {
    setBusy(true);
    try {
      if (await onSave(name.trim(), plan)) onClose();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {accounts.toLocaleString("en-IN")} {portfolio.isTest ? "test" : "real"}{" "}
            {accounts === 1 ? "account" : "accounts"} in {portfolio.name}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!problem && !busy) void save();
          }}
        >
          <Field label="Name" id="campaign-name">
            <Input
              id="campaign-name"
              value={name}
              maxLength={80}
              placeholder="For example: December follow-up"
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="First day" id="campaign-from">
              <Input
                id="campaign-from"
                type="date"
                min={istParts(now).day}
                value={plan.startDate}
                onChange={(e) => {
                  const startDate = e.target.value;
                  set({
                    startDate,
                    endDate: plan.endDate < startDate ? startDate : plan.endDate,
                  });
                }}
              />
            </Field>
            <Field label="Last day" id="campaign-to">
              <Input
                id="campaign-to"
                type="date"
                min={plan.startDate}
                value={plan.endDate}
                onChange={(e) => set({ endDate: e.target.value })}
              />
            </Field>
            <Field label="Start calling at" id="campaign-start">
              <Input
                id="campaign-start"
                type="time"
                min={company.windowStart}
                max={company.windowEnd}
                value={plan.windowStart}
                onChange={(e) => set({ windowStart: e.target.value })}
              />
            </Field>
            <Field label="Stop calling at" id="campaign-end">
              <Input
                id="campaign-end"
                type="time"
                min={company.windowStart}
                max={company.windowEnd}
                value={plan.windowEnd}
                onChange={(e) => set({ windowEnd: e.target.value })}
              />
            </Field>
          </div>
          <div className="space-y-1.5" role="group" aria-label="Days of the week">
            <span className="text-xs font-medium">Days</span>
            <div className="flex flex-wrap gap-1.5">
              {WEEK.map(([d, label]) => {
                const on = plan.weekdays.includes(d);
                return (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={on}
                    onClick={() =>
                      set({
                        weekdays: on ? plan.weekdays.filter((x) => x !== d) : [...plan.weekdays, d],
                      })
                    }
                    className={cn(
                      "rounded-md border px-2.5 py-1 text-xs font-medium",
                      on
                        ? "border-foreground bg-foreground text-background"
                        : "border-border text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="If there is no conversation" id="campaign-tries">
              <Select
                value={String(plan.maxTries)}
                onValueChange={(v) =>
                  set({
                    maxTries: Number(v),
                    ...(v === "1" ? { triesPerDay: 1 } : {}),
                  })
                }
              >
                <SelectTrigger id="campaign-tries">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="1">Call only once</SelectItem>
                  {[2, 3, 4, 5, 6, 8, 10].map((n) => (
                    <SelectItem key={n} value={String(n)}>
                      Up to {n} calls in all
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="In one day" id="campaign-per-day">
              <Select
                value={String(plan.triesPerDay)}
                disabled={plan.maxTries === 1}
                onValueChange={(v) => set({ triesPerDay: Number(v) })}
              >
                <SelectTrigger id="campaign-per-day">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="1">One call</SelectItem>
                  <SelectItem value="2">Two, {RETRY_GAP_HOURS} hours apart</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          </div>
          {problem ? (
            <p role="alert" className="text-sm text-amber-600">
              {problem}
            </p>
          ) : (
            <div className="space-y-1 rounded-md bg-muted/50 px-3 py-2 text-sm">
              <p className="font-medium">{planWords(plan)}</p>
              {time && (
                <p
                  className={cn(
                    "text-xs",
                    time.enough ? "text-muted-foreground" : "text-amber-600",
                  )}
                >
                  {time.enough
                    ? `Calling everybody once takes ${hours(time.needed)} of the ${hours(time.hours)} you chose, if the AI has no other list.`
                    : `Calling everybody once takes ${hours(time.needed)}, but these days and hours give ${hours(time.hours)}. Some accounts won't be called.`}
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                Anyone who has paid, was already spoken to that day, or whose promise isn&apos;t due
                yet is skipped.
              </p>
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!!problem || busy}>
              {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
              {saveLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function hours(h: number): string {
  if (h < 1) return "less than an hour";
  const n = Math.round(h);
  return `about ${n} ${n === 1 ? "hour" : "hours"}`;
}
