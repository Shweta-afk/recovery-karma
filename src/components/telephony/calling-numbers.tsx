// Company-side calling numbers (user, 2026-11-20):
//  - CompanyCallingNumbersCard — admin marks which of the company's numbers are for Manual Dial.
//  - PortfolioNumbersPicker — manager picks which numbers a portfolio calls from (upload page).
//  - PortfolioNumbersButton — the same, for an existing portfolio (portfolio header).
// Server: src/lib/calling-numbers.server.ts. Rules: telephony/did-rules.ts pickCallerNumber.
import { useEffect, useState } from "react";
import { BotMessageSquare, Loader2, PhoneOutgoing, Save } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { getAccessToken } from "@/lib/access-token";
import {
  getCompanyCallingNumbers,
  getMyManualNumbers,
  getPortfolioNumbers,
  setAiDailyLimit,
  setManualNumbers,
  setPortfolioNumbers,
  type CallingNumber,
  type CompanyCallingNumbers,
  type PortfolioNumbers,
} from "@/lib/calling-numbers.server";

function errText(e: unknown, fallback: string) {
  return e instanceof Error ? e.message : fallback;
}

/** "079 6926 3701" — numbers are stored as 10 digits without the leading 0. */
export function formatNumber(n: string): string {
  return n.length === 10 ? `0${n.slice(0, 2)} ${n.slice(2, 6)} ${n.slice(6)}` : n;
}

function NumberMeta({ n }: { n: CallingNumber }) {
  return (
    <span className="text-[11px] text-muted-foreground">
      {n.callsToday} call{n.callsToday === 1 ? "" : "s"} today
      {n.dailyCap ? ` of ${n.dailyCap}` : ""}
      {n.resting && " · resting"}
      {!n.hasPrefix && " · not set up yet"}
    </span>
  );
}

// ─── Who sees any of this ──────────────────────────────────────────────────────────
// Only companies that hold numbers of their own (user, 2026-11-20: Axiotta tests it first; the
// rest get it when a superadmin gives them numbers). Everyone else sees nothing new.

let hasNumbersPromise: Promise<boolean> | null = null;

/** True once we know the signed-in user's company holds calling numbers. Asked once per page load. */
export function useCompanyHasNumbers(): boolean {
  const [has, setHas] = useState(false);
  useEffect(() => {
    hasNumbersPromise ??= (async () => {
      try {
        const r = await getMyManualNumbers({ data: { accessToken: await getAccessToken() } });
        return r.companyHasNumbers;
      } catch {
        hasNumbersPromise = null;
        return false;
      }
    })();
    let live = true;
    void hasNumbersPromise.then((v) => live && setHas(v));
    return () => {
      live = false;
    };
  }, []);
  return has;
}

// ─── Admin ──────────────────────────────────────────────────────────────────────

/** The numbers only the AI calls from, how much each was used, and its daily limit. */
function AiNumbers({
  ai,
  onSaved,
}: {
  ai: NonNullable<CompanyCallingNumbers["ai"]>;
  onSaved: () => Promise<void>;
}) {
  const caps = [...new Set(ai.numbers.map((n) => n.cap))];
  const [limit, setLimit] = useState(caps.length === 1 ? String(caps[0]) : "");
  const [saving, setSaving] = useState(false);
  const value = Number(limit);
  const valid = Number.isInteger(value) && value >= 1 && value <= ai.maxLimit;
  const calls = ai.numbers.reduce((s, n) => s + n.callsToday, 0);
  const capacity = ai.numbers.reduce((s, n) => s + n.cap, 0);

  const save = async () => {
    setSaving(true);
    try {
      await setAiDailyLimit({ data: { accessToken: await getAccessToken(), limit: value } });
      toast.success(`The AI may make ${value} calls a day from each of its numbers.`);
      await onSaved();
    } catch (e) {
      toast.error(errText(e, "Could not save"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mb-4 rounded-md border border-border">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border px-3 py-2">
        <div>
          <div className="flex items-center gap-1.5 text-sm font-medium">
            <BotMessageSquare className="h-4 w-4 text-primary" />
            Numbers only the AI uses
          </div>
          <p className="text-xs text-muted-foreground">
            {calls} AI call{calls === 1 ? "" : "s"} today of {capacity} allowed. Your team never
            calls from these. When all of them reach the limit, the AI waits until the next day.
          </p>
        </div>
        <form
          className="flex items-center gap-2 text-xs"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) void save();
          }}
        >
          <label htmlFor="ai-daily-limit">Calls a day per number</label>
          <Input
            id="ai-daily-limit"
            type="number"
            min={1}
            max={ai.maxLimit}
            value={limit}
            placeholder={caps.length > 1 ? "mixed" : undefined}
            onChange={(e) => setLimit(e.target.value)}
            className="h-8 w-20 text-xs"
          />
          <Button type="submit" size="sm" variant="outline" disabled={!valid || saving}>
            {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : "Save"}
          </Button>
        </form>
      </div>
      {limit !== "" && !valid && (
        <p className="px-3 pt-2 text-xs text-destructive">
          Enter a whole number from 1 to {ai.maxLimit}.
        </p>
      )}
      <div className="divide-y divide-border px-3">
        {ai.numbers.map((n) => (
          <div key={n.id} className="flex items-center justify-between gap-3 py-1.5 text-xs">
            <span className="font-mono text-sm">{formatNumber(n.number)}</span>
            <span className="text-right tabular-nums text-muted-foreground">
              {n.callsToday} of {n.cap} today
              {n.calls7d > 0 &&
                ` · ${Math.round((n.answered7d / n.calls7d) * 100)}% picked up in 7 days`}
              {n.resting && " · resting"}
              {!n.hasPrefix && " · not set up yet"}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function CompanyCallingNumbersCard() {
  const [data, setData] = useState<CompanyCallingNumbers | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = async () => {
    try {
      setData(await getCompanyCallingNumbers({ data: { accessToken: await getAccessToken() } }));
      setError(null);
    } catch (e) {
      setError(errText(e, "Could not load calling numbers"));
    }
  };
  useEffect(() => {
    void load();
  }, []);

  const toggle = async (n: CompanyCallingNumbers["numbers"][number], manual: boolean) => {
    if (manual && n.portfolios.length) {
      const names = n.portfolios.map((p) => p.name).join(", ");
      if (
        !window.confirm(
          `${formatNumber(n.number)} is used by ${names}. Keeping it for Manual Dial takes it off ${n.portfolios.length === 1 ? "that portfolio" : "those portfolios"}. Continue?`,
        )
      )
        return;
    }
    setBusy(n.id);
    try {
      const r = await setManualNumbers({
        data: { accessToken: await getAccessToken(), ids: [n.id], manual },
      });
      toast.success(
        manual
          ? `Kept for Manual Dial${r.removedFromPortfolios ? ` · removed from ${r.removedFromPortfolios} portfolio${r.removedFromPortfolios === 1 ? "" : "s"}` : ""}`
          : "Available to portfolios again",
      );
      await load();
    } catch (e) {
      toast.error(errText(e, "Could not save"));
    } finally {
      setBusy(null);
    }
  };

  const manualCount =
    (data?.numbers.filter((n) => n.manual).length ?? 0) + (data?.daily?.today ? 1 : 0);
  // A company without numbers of its own sees nothing (nothing to choose).
  if (!error && (!data || (data.numbers.length === 0 && !data.daily && !data.ai))) return null;

  return (
    <Card>
      <CardHeader className="border-b border-border pb-3">
        <CardTitle className="text-sm font-semibold flex items-center gap-2">
          <PhoneOutgoing className="h-4 w-4 text-primary" />
          Calling numbers
        </CardTitle>
        <p className="text-xs text-muted-foreground mt-0.5">
          The numbers borrowers see when your team calls. Numbers kept for <b>Manual Dial</b> are
          the only ones Manual Dial uses, and are never used for Call Queue calls. Managers choose
          which of the other numbers each portfolio calls from, on the portfolio page. Calls rotate
          across the allowed numbers.
        </p>
      </CardHeader>
      <CardContent className="pt-4">
        {error && <p className="text-xs text-destructive">{error}</p>}
        {!data && !error && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
        {data?.ai && <AiNumbers ai={data.ai} onSaved={load} />}
        {data?.daily && (
          <div className="mb-3 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs">
            <div className="font-medium">
              Fresh number today:{" "}
              {data.daily.today ? (
                <span className="font-mono">{formatNumber(data.daily.today)}</span>
              ) : (
                <span className="text-muted-foreground">not ready yet — SamvadX is on it</span>
              )}
              {data.daily.today && (
                <span className="ml-2 font-normal text-muted-foreground">
                  {data.daily.todayCalls} call{data.daily.todayCalls === 1 ? "" : "s"} today
                </span>
              )}
            </div>
            <p className="mt-0.5 text-muted-foreground">
              Your company has {data.daily.size} daily numbers kept by SamvadX. Each morning one of
              them becomes a fresh number that agents can choose for a call on Manual Dial
              (&quot;Use today&apos;s fresh number&quot;); it is never used unless they choose it.
              The others rest. Borrowers who call any of them back still reach your company.
            </p>
          </div>
        )}
        {data && data.numbers.length === 0 && !data.daily && !data.ai && (
          <p className="text-xs text-muted-foreground">
            Your company has no numbers of its own yet — calls go out on the calling service's
            default number. Ask SamvadX support for numbers.
          </p>
        )}
        {data && data.numbers.length > 0 && (
          <>
            {manualCount === 0 && (
              <p className="mb-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
                No numbers are kept for Manual Dial, so Manual Dial calls can't go out. Switch on at
                least one below.
              </p>
            )}
            <div className="divide-y divide-border">
              {data.numbers.map((n) => (
                <div key={n.id} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <div className="font-mono text-sm">
                      {formatNumber(n.number)}
                      {n.label && (
                        <span className="ml-2 font-sans text-xs text-muted-foreground">
                          {n.label}
                        </span>
                      )}
                    </div>
                    <NumberMeta n={n} />
                    {!n.manual && (
                      <div className="text-[11px] text-muted-foreground truncate">
                        {n.portfolios.length
                          ? `Portfolios: ${n.portfolios.map((p) => p.name).join(", ")}`
                          : "Not on any portfolio yet"}
                      </div>
                    )}
                  </div>
                  <label className="flex flex-shrink-0 items-center gap-2 text-xs">
                    {busy === n.id && <Loader2 className="h-3 w-3 animate-spin" />}
                    Manual Dial
                    <Switch
                      checked={n.manual}
                      disabled={busy !== null}
                      onCheckedChange={(v) => void toggle(n, v)}
                    />
                  </label>
                </div>
              ))}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Manager ────────────────────────────────────────────────────────────────────

/** Loads what a portfolio may choose from (and, for an existing one, what it has). */
export function usePortfolioNumbers(portfolioId: string | null, enabled = true) {
  const [data, setData] = useState<PortfolioNumbers | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = async () => {
    try {
      setData(
        await getPortfolioNumbers({ data: { accessToken: await getAccessToken(), portfolioId } }),
      );
      setError(null);
    } catch (e) {
      setError(errText(e, "Could not load calling numbers"));
    }
  };
  useEffect(() => {
    if (enabled) void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [portfolioId, enabled]);
  return { data, error, reload };
}

/** Checkbox list of the numbers a portfolio may call from. Controlled. */
export function PortfolioNumbersPicker({
  data,
  error,
  value,
  onChange,
  disabled,
}: {
  data: PortfolioNumbers | null;
  error: string | null;
  value: string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
}) {
  if (error) return <p className="text-xs text-destructive">{error}</p>;
  if (!data) return <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />;
  if (!data.companyHasNumbers)
    return (
      <p className="text-xs text-muted-foreground">
        Your company has no calling numbers of its own yet, so calls go out on the calling service's
        default number. Nothing to choose.
      </p>
    );
  if (!data.choices.length)
    return (
      <p className="text-xs text-amber-700 dark:text-amber-400">
        Every one of your company's numbers is kept for Manual Dial. Ask your admin to free some
        (Settings → Calling numbers) — this portfolio can't call until it has numbers.
      </p>
    );
  const chosen = new Set(value);
  const set = (id: string, on: boolean) => {
    const next = new Set(chosen);
    if (on) next.add(id);
    else next.delete(id);
    onChange(data.choices.map((c) => c.id).filter((x) => next.has(x)));
  };
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-xs">
        <span className="text-muted-foreground">
          {value.length} of {data.choices.length} chosen · calls rotate across them
        </span>
        <span className="flex gap-2">
          <button
            type="button"
            className="text-primary hover:underline disabled:opacity-50"
            disabled={disabled}
            onClick={() => onChange(data.choices.map((c) => c.id))}
          >
            All
          </button>
          <button
            type="button"
            className="text-primary hover:underline disabled:opacity-50"
            disabled={disabled}
            onClick={() => onChange([])}
          >
            None
          </button>
        </span>
      </div>
      <div className="grid gap-1.5 sm:grid-cols-2">
        {data.choices.map((n) => (
          <label
            key={n.id}
            className="flex items-start gap-2 rounded-md border border-border px-2 py-1.5"
          >
            <Checkbox
              checked={chosen.has(n.id)}
              disabled={disabled}
              onCheckedChange={(v) => set(n.id, v === true)}
              className="mt-0.5"
            />
            <span className="min-w-0">
              <span className="block font-mono text-xs">
                {formatNumber(n.number)}
                {n.label && (
                  <span className="ml-1.5 font-sans text-muted-foreground">{n.label}</span>
                )}
              </span>
              <NumberMeta n={n} />
            </span>
          </label>
        ))}
      </div>
      {value.length === 0 && (
        <p className="text-xs text-amber-700 dark:text-amber-400">
          No numbers chosen — this portfolio's Call Queue calls won't go out until you choose at
          least one.
        </p>
      )}
    </div>
  );
}

/** Save a portfolio's numbers (after upload, or from the portfolio page). */
export async function savePortfolioNumbers(portfolioId: string, ids: string[]): Promise<void> {
  await setPortfolioNumbers({ data: { accessToken: await getAccessToken(), portfolioId, ids } });
}

/** Portfolio header button → dialog to change which numbers it calls from. Managers/admins only;
 *  the server re-checks ownership. */
export function PortfolioNumbersButton({
  portfolioId,
  portfolioName,
}: {
  portfolioId: string;
  portfolioName: string;
}) {
  const [open, setOpen] = useState(false);
  const hasNumbers = useCompanyHasNumbers();
  const { data, error, reload } = usePortfolioNumbers(portfolioId, open);
  const [value, setValue] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (data) setValue(data.chosen);
  }, [data]);

  const save = async () => {
    setSaving(true);
    try {
      await savePortfolioNumbers(portfolioId, value);
      toast.success(
        value.length
          ? `${portfolioName} calls from ${value.length} number${value.length === 1 ? "" : "s"}`
          : `${portfolioName} has no calling numbers — its calls won't go out`,
      );
      await reload();
      setOpen(false);
    } catch (e) {
      toast.error(errText(e, "Could not save"));
    } finally {
      setSaving(false);
    }
  };

  if (!hasNumbers) return null;
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        className="h-7 gap-1 text-xs"
        onClick={() => setOpen(true)}
        title="Which numbers borrowers see when this portfolio is called"
      >
        <PhoneOutgoing className="h-3 w-3" />
        Calling numbers
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        {/* Capped to the screen: with many numbers the list scrolls inside the dialog, so the
            title and Save stay reachable at any display size. */}
        <DialogContent className="flex max-h-[90vh] w-[calc(100vw-2rem)] max-w-2xl flex-col">
          <DialogHeader className="shrink-0 pr-6">
            <DialogTitle className="break-words leading-snug">
              Calling numbers · {portfolioName}
            </DialogTitle>
            <DialogDescription>
              Every Call Queue call on this portfolio — click-to-call, Progressive and Productive
              Dial — goes out on one of these, rotating. Manual Dial uses its own numbers.
            </DialogDescription>
          </DialogHeader>
          <div className="-mx-6 min-h-0 flex-1 overflow-y-auto px-6">
            <PortfolioNumbersPicker
              data={data}
              error={error}
              value={value}
              onChange={setValue}
              disabled={saving}
            />
          </div>
          {data?.companyHasNumbers && data.choices.length > 0 && (
            <div className="flex shrink-0 justify-end border-t border-border pt-3">
              <Button size="sm" className="gap-1" disabled={saving} onClick={() => void save()}>
                {saving ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Save className="h-3 w-3" />
                )}
                Save
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
