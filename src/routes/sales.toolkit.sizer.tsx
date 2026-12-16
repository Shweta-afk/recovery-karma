import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  DIALLER_MODE_LABEL,
  DIALLER_MODES,
  SIZER_DEFAULTS,
  formatDuration,
  normaliseInputs,
  size,
  type DiallerMode,
} from "@/lib/sales/toolkit/capacity-rules";

export const Route = createFileRoute("/sales/toolkit/sizer")({
  head: () => ({ meta: [{ title: "Capacity sizer · SamvadX Sales" }] }),
  component: CapacitySizerPage,
});

// Sales toolkit, idea 1 (2026-12-07): how many agents, dialler lines and calling numbers a
// prospect would need, and the seat revenue at a proposed price. Pure arithmetic in the browser:
// nothing is saved and no company data is read. Rules: src/lib/sales/toolkit/capacity-rules.ts.

type Form = {
  accounts: string;
  attempts: string;
  workingDays: string;
  shiftHours: string;
  breakMinutes: string;
  contactPct: string;
  talkSeconds: string;
  wrapSeconds: string;
  ringSeconds: string;
  utilisationPct: string;
  mode: DiallerMode;
  linesPerAgent: string;
  numberCap: string;
  numberCeiling: string;
  price: string;
};

const START: Form = {
  accounts: "1000",
  attempts: String(SIZER_DEFAULTS.attemptsPerAccountPerMonth),
  workingDays: String(SIZER_DEFAULTS.workingDaysPerMonth),
  shiftHours: String(SIZER_DEFAULTS.shiftHours),
  breakMinutes: String(SIZER_DEFAULTS.breakMinutes),
  contactPct: String(Math.round(SIZER_DEFAULTS.contactRate * 100)),
  talkSeconds: String(SIZER_DEFAULTS.talkSecondsPerContact),
  wrapSeconds: String(SIZER_DEFAULTS.wrapSecondsPerCall),
  ringSeconds: String(SIZER_DEFAULTS.ringSecondsPerCall),
  utilisationPct: String(Math.round(SIZER_DEFAULTS.utilisation * 100)),
  mode: "productive",
  linesPerAgent: String(SIZER_DEFAULTS.linesPerAgent),
  numberCap: String(SIZER_DEFAULTS.numberDailyCap),
  numberCeiling: String(SIZER_DEFAULTS.numberPlanningCeiling),
  price: "",
};

const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
const num = (n: number) => n.toLocaleString("en-IN");

function CapacitySizerPage() {
  const [f, setF] = useState<Form>(START);
  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setF((s) => ({ ...s, [k]: e.target.value }));

  const out = useMemo(
    () =>
      size(
        normaliseInputs({
          accounts: f.accounts,
          attemptsPerAccountPerMonth: f.attempts,
          workingDaysPerMonth: f.workingDays,
          shiftHours: f.shiftHours,
          breakMinutes: f.breakMinutes,
          contactRate: Number(f.contactPct) / 100,
          talkSecondsPerContact: f.talkSeconds,
          wrapSecondsPerCall: f.wrapSeconds,
          ringSecondsPerCall: f.ringSeconds,
          utilisation: Number(f.utilisationPct) / 100,
          mode: f.mode,
          linesPerAgent: f.linesPerAgent,
          numberDailyCap: f.numberCap,
          numberPlanningCeiling: f.numberCeiling,
          pricePerSeatPerMonth: f.price,
        }),
      ),
    [f],
  );
  const r = out.base;
  const productive = f.mode === "productive";

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-semibold text-foreground">Capacity &amp; pricing sizer</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Estimate the agents, dialler lines and calling numbers a prospect would need, from its
          book size and call facts. Nothing is saved, and no company data is read. Every figure is
          an estimate from the numbers you enter.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">The prospect&apos;s book</CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-4">
            <Field
              label="Live accounts to work"
              id="accounts"
              value={f.accounts}
              onChange={set("accounts")}
            />
            <Field
              label="Dials per account / month"
              id="attempts"
              value={f.attempts}
              onChange={set("attempts")}
            />
            <Field
              label="Working days / month"
              id="days"
              value={f.workingDays}
              onChange={set("workingDays")}
            />
            <Field
              label="Share of dials that reach a person (%)"
              id="contact"
              value={f.contactPct}
              onChange={set("contactPct")}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Shift &amp; call facts</CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-4">
            <div className="col-span-2 space-y-1.5">
              <Label htmlFor="mode">Dialling mode</Label>
              <select
                id="mode"
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                value={f.mode}
                onChange={(e) => setF((s) => ({ ...s, mode: e.target.value as DiallerMode }))}
              >
                {DIALLER_MODES.map((m) => (
                  <option key={m} value={m}>
                    {DIALLER_MODE_LABEL[m]}
                  </option>
                ))}
              </select>
            </div>
            <Field
              label="Shift (hours, max 12)"
              id="shift"
              value={f.shiftHours}
              onChange={set("shiftHours")}
            />
            <Field
              label="Break (minutes)"
              id="break"
              value={f.breakMinutes}
              onChange={set("breakMinutes")}
            />
            <Field
              label="Talk per connected call (s)"
              id="talk"
              value={f.talkSeconds}
              onChange={set("talkSeconds")}
            />
            <Field
              label="Wrap-up per call (s)"
              id="wrap"
              value={f.wrapSeconds}
              onChange={set("wrapSeconds")}
            />
            <Field
              label="Ring per call (s), Progressive only"
              id="ring"
              value={f.ringSeconds}
              onChange={set("ringSeconds")}
              disabled={productive}
            />
            <Field
              label="Agent time on dialling (%)"
              id="util"
              value={f.utilisationPct}
              onChange={set("utilisationPct")}
            />
            <Field
              label="Lines per agent (Productive)"
              id="lines"
              value={f.linesPerAgent}
              onChange={set("linesPerAgent")}
              disabled={!productive}
            />
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Pricing &amp; number limits</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-4">
          <Field
            label="Proposed price per agent seat / month (₹)"
            id="price"
            value={f.price}
            onChange={set("price")}
          />
          <Field
            label="Calls per number per day (cap)"
            id="cap"
            value={f.numberCap}
            onChange={set("numberCap")}
          />
          <Field
            label="Plan each number up to (per day)"
            id="ceiling"
            value={f.numberCeiling}
            onChange={set("numberCeiling")}
          />
          <p className="self-end text-xs text-muted-foreground">
            The platform default cap is 150 a day; numbers are planned to 120, the level below which
            a number shows green.
          </p>
        </CardContent>
      </Card>

      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <Stat
          label="Agents needed"
          value={num(r.agents)}
          hint={r.agents ? `${num(r.dialsPerAgentDay)} dials per agent a day` : ""}
        />
        <Stat
          label="Dialler lines"
          value={productive ? num(r.lines) : "—"}
          hint={
            productive
              ? `${f.linesPerAgent || SIZER_DEFAULTS.linesPerAgent} per agent`
              : "Progressive Dial uses one line per agent"
          }
        />
        <Stat
          label="Calling numbers"
          value={num(r.numbers)}
          hint={`for ${num(r.dialsPerDay)} dials a day`}
        />
        <Stat
          label="Seat revenue / month"
          value={f.price ? inr(r.seatRevenuePerMonth) : "—"}
          hint={f.price ? `${r.agents} seats × ${inr(Number(f.price))}` : "Enter a price to see it"}
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">How it adds up</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
            <li>
              {num(r.dialsPerMonth)} dials a month ({f.accounts || 0} accounts × {f.attempts || 0}),
              about {num(r.dialsPerDay)} a working day.
            </li>
            <li>
              Each dial costs about {formatDuration(r.secondsPerDial)} of agent time (wrap-up
              {productive ? "" : ", ring"}
              {" and talk on the connected share)."}
            </li>
            <li>
              An agent has {formatDuration(r.productiveSecondsPerAgentDay)} after the break and
              works {f.utilisationPct}% of it on dialling, so about {num(r.dialsPerAgentDay)} dials
              a day.
            </li>
            {r.agents > 0 && (
              <li>
                If the contact share is 5 points lower, the book needs{" "}
                {num(out.agentsIfContactLower)} agent{out.agentsIfContactLower === 1 ? "" : "s"}; 5
                points higher, {num(out.agentsIfContactHigher)}.
              </li>
            )}
          </ul>
          {out.warnings.length > 0 && (
            <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
              {out.warnings.map((w) => (
                <p key={w}>{w}</p>
              ))}
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            Not measured: this is not a forecast of collections, and the prospect&apos;s own contact
            rate, talk time and shift will change the answer. Calls must still follow the calling
            window (08:00–20:00 IST) and the do-not-call list.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

function Field({
  label,
  id,
  value,
  onChange,
  disabled,
}: {
  label: string;
  id: string;
  value: string;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-xs">
        {label}
      </Label>
      <Input id={id} type="number" min={0} value={value} onChange={onChange} disabled={disabled} />
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <Card>
      <CardContent className="p-4">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="mt-1 text-2xl font-semibold text-foreground">{value}</p>
        {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
      </CardContent>
    </Card>
  );
}
