import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { Bot, Loader2, PhoneOutgoing, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AiCompaniesCard } from "@/components/superadmin/ai-companies-card";
import { getAccessToken } from "@/lib/access-token";
import { errorText } from "@/lib/app-error";
import { AI_LANGUAGES, AI_LANGUAGE_CODES, type AiLanguage } from "@/lib/ai-agent/languages";
import {
  getAiCallsOverview,
  startAiTestCall,
  type AiCallsOverview,
} from "@/lib/ai-call-actions.server";

// Place AI test calls to our own phones, or a demo call to anyone who agreed to one (2026-12-25), and
// read what came back.
// Superadmin only. See docs/AI_AGENT_INSTRUCTIONS.md.
export const Route = createFileRoute("/superadmin/ai-calls")({
  head: () => ({ meta: [{ title: "AI Calling · SamvadX Platform" }] }),
  component: AiCallsPage,
});

const when = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("en-IN", {
        timeZone: "Asia/Kolkata",
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "—";

const LANGS = AI_LANGUAGE_CODES.map((v) => ({ v, l: AI_LANGUAGES[v] }));

function AiCallsPage() {
  const [data, setData] = useState<AiCallsOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    clientId: "",
    phone: "",
    language: "hi" as AiLanguage,
    borrowerName: "",
    lenderName: "",
    amountDue: "",
    settlementOffer: "",
    principalOutstanding: "",
    dueDate: "",
    loanReference: "",
    purpose: "overdue" as "reminder" | "overdue" | "broken_ptp",
    humanAvailable: false,
    loanAmount: "",
    emi: "",
    agreed: false,
  });
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) =>
    setForm((f) => ({ ...f, [k]: v }));

  // A made-up loan, so a demo needs only the person's name and phone.
  const fillSample = () => {
    const due = new Date(Date.now() - 10 * 86_400_000);
    setForm((f) => ({
      ...f,
      lenderName: "Demo Bank",
      amountDue: "5250",
      settlementOffer: "",
      principalOutstanding: "82000",
      loanAmount: "100000",
      emi: "5250",
      dueDate: due.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }),
      loanReference: "DEMO1234",
      purpose: "overdue",
      humanAvailable: false,
    }));
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const d = await getAiCallsOverview({ data: { accessToken: await getAccessToken() } });
      setData(d);
      setForm((f) => (f.clientId || !d.companies[0] ? f : { ...f, clientId: d.companies[0].id }));
    } catch (e) {
      toast.error(errorText(e, "Could not load AI calls."));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const place = async () => {
    const problem = formProblem(form);
    if (problem) {
      toast.error(problem);
      return;
    }
    setBusy(true);
    try {
      await startAiTestCall({
        data: {
          accessToken: await getAccessToken(),
          clientId: form.clientId,
          phone: form.phone,
          language: form.language,
          borrowerName: form.borrowerName,
          lenderName: form.lenderName,
          amountDue: form.amountDue ? Number(form.amountDue.replace(/[^\d.]/g, "")) : null,
          settlementOffer: form.settlementOffer
            ? Number(form.settlementOffer.replace(/[^\d.]/g, ""))
            : null,
          principalOutstanding: form.principalOutstanding
            ? Number(form.principalOutstanding.replace(/[^\d.]/g, ""))
            : null,
          dueDate: form.dueDate || null,
          loanReference: form.loanReference || null,
          purpose: form.purpose,
          humanAvailable: form.humanAvailable,
          loanAmount: rupees(form.loanAmount),
          emi: rupees(form.emi),
          agreed: form.agreed,
        },
      });
      // The next person has to agree too.
      set("agreed", false);
      toast.success("AI call placed. The result appears below when the call ends.");
      void load();
    } catch (e) {
      toast.error(errorText(e, "The AI call was not placed."));
    } finally {
      setBusy(false);
    }
  };

  const ready = data?.configured && !data.tableMissing;
  const canPlace =
    ready && form.clientId && form.phone && form.borrowerName.trim() && form.lenderName.trim();

  return (
    <div className="space-y-6 p-6">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold">
            <Bot className="h-6 w-6" /> AI Calling
          </h1>
          <p className="text-sm text-muted-foreground">
            Which companies have the AI agent and how much of it, test and demo calls, and the
            latest AI calls. Companies don&apos;t see this page.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          <RefreshCw className="mr-1 h-4 w-4" /> Refresh
        </Button>
      </div>

      {data && !data.configured && (
        <Card className="border-amber-300 bg-amber-50 dark:bg-amber-950/30">
          <CardContent className="pt-6 text-sm">
            AI calling isn't set up on the server yet. Missing: {data.missing.join(", ")}.
          </CardContent>
        </Card>
      )}
      {data?.tableMissing && (
        <Card className="border-amber-300 bg-amber-50 dark:bg-amber-950/30">
          <CardContent className="pt-6 text-sm">
            The AI calls table doesn't exist yet. Apply migrations/20261207_ai_calls.sql.
          </CardContent>
        </Card>
      )}

      <AiCompaniesCard />

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">Test or demo call</CardTitle>
            <Button variant="outline" size="sm" onClick={fillSample}>
              Fill sample loan
            </Button>
          </div>
          {data?.configured && (
            <p className="text-sm text-muted-foreground">
              Call any mobile for a demo, between 8 am and 8 pm. Use made-up loan details. Our own
              test phones: {data.pilotNumbers.length ? data.pilotNumbers.join(", ") : "none set"}.
            </p>
          )}
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Calling for (company)">
            <Select value={form.clientId} onValueChange={(v) => set("clientId", v)}>
              <SelectTrigger>
                <SelectValue placeholder="Pick a company" />
              </SelectTrigger>
              <SelectContent>
                {data?.companies.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Phone (any 10-digit mobile)">
            <Input
              value={form.phone}
              onChange={(e) => set("phone", e.target.value)}
              inputMode="tel"
            />
          </Field>
          <Field label="Language to start in">
            <Select
              value={form.language}
              onValueChange={(v) => set("language", v as typeof form.language)}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LANGS.map((l) => (
                  <SelectItem key={l.v} value={l.v}>
                    {l.l}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Name of the person you are calling">
            <Input
              value={form.borrowerName}
              onChange={(e) => set("borrowerName", e.target.value)}
            />
          </Field>
          <Field label="Lender (bank)">
            <Input value={form.lenderName} onChange={(e) => set("lenderName", e.target.value)} />
          </Field>
          <Field label="Amount due (₹)">
            <Input
              value={form.amountDue}
              onChange={(e) => set("amountDue", e.target.value)}
              inputMode="decimal"
            />
          </Field>
          <Field label="First settlement offer (₹, optional)">
            <Input
              value={form.settlementOffer}
              onChange={(e) => set("settlementOffer", e.target.value)}
              inputMode="decimal"
              placeholder="Blank = the AI names no amount"
            />
          </Field>
          <Field label="Principal outstanding / POS (₹, optional)">
            <Input
              value={form.principalOutstanding}
              onChange={(e) => set("principalOutstanding", e.target.value)}
              inputMode="decimal"
              placeholder="Blank = the AI says it doesn't have it"
            />
          </Field>
          <Field label="Loan amount taken (₹, optional)">
            <Input
              value={form.loanAmount}
              onChange={(e) => set("loanAmount", e.target.value)}
              inputMode="decimal"
            />
          </Field>
          <Field label="EMI (₹, optional)">
            <Input
              value={form.emi}
              onChange={(e) => set("emi", e.target.value)}
              inputMode="decimal"
            />
          </Field>
          <Field label="Due date">
            <Input
              type="date"
              value={form.dueDate}
              onChange={(e) => set("dueDate", e.target.value)}
            />
          </Field>
          <Field label="Loan ID (the AI tells the borrower the last 4)">
            <Input
              value={form.loanReference}
              onChange={(e) => set("loanReference", e.target.value)}
            />
          </Field>
          <Field label="Purpose">
            <Select
              value={form.purpose}
              onValueChange={(v) => set("purpose", v as typeof form.purpose)}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="reminder">Reminder before due date</SelectItem>
                <SelectItem value="overdue">Overdue</SelectItem>
                <SelectItem value="broken_ptp">Missed promise</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <div className="flex items-center gap-2 sm:col-span-2 lg:col-span-3">
            <Switch
              checked={form.humanAvailable}
              onCheckedChange={(v) => set("humanAvailable", v)}
              id="human"
            />
            <Label htmlFor="human">An agent can take a handover right now</Label>
          </div>
          <div className="flex items-center gap-2 sm:col-span-2 lg:col-span-3">
            <Switch
              checked={form.agreed}
              onCheckedChange={(v) => set("agreed", v)}
              id="agreed"
              className="shrink-0"
            />
            <Label htmlFor="agreed" className="leading-snug">
              This person knows an AI will call them now and agreed to it. The call is recorded.
              (Not needed for our own test phones.)
            </Label>
          </div>
          <div className="sm:col-span-2 lg:col-span-3">
            <Button onClick={() => void place()} disabled={!canPlace || busy}>
              {busy ? (
                <Loader2 className="mr-1 h-4 w-4 animate-spin" />
              ) : (
                <PhoneOutgoing className="mr-1 h-4 w-4" />
              )}
              Place AI call
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Recent AI calls</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {!data?.calls.length ? (
            <p className="text-sm text-muted-foreground">
              {loading ? "Loading…" : "No AI calls yet."}
            </p>
          ) : (
            <table className="w-full text-sm">
              <thead className="text-left text-muted-foreground">
                <tr>
                  <th className="py-2 pr-3">When</th>
                  <th className="pr-3">Company</th>
                  <th className="pr-3">Phone</th>
                  <th className="pr-3">Lang</th>
                  <th className="pr-3">Status</th>
                  <th className="pr-3">Outcome</th>
                  <th className="pr-3">Talk</th>
                  <th className="pr-3">Summary</th>
                </tr>
              </thead>
              <tbody>
                {data.calls.map((c) => (
                  <tr key={c.id} className="border-t align-top">
                    <td className="py-2 pr-3 whitespace-nowrap">{when(c.created_at)}</td>
                    <td className="pr-3">{c.companyName}</td>
                    <td className="pr-3 whitespace-nowrap">{c.phone}</td>
                    <td className="pr-3">{c.language}</td>
                    <td className="pr-3">
                      <Badge variant={c.status === "connected" ? "default" : "secondary"}>
                        {c.status}
                      </Badge>
                    </td>
                    <td className="pr-3">
                      {c.ai_outcome ?? "—"}
                      {c.promise_amount
                        ? ` · ₹${Number(c.promise_amount).toLocaleString("en-IN")} on ${c.promise_date}`
                        : ""}
                      {c.callback_at ? ` · ${c.callback_at}` : ""}
                      {c.needs_human && (
                        <Badge variant="outline" className="ml-1">
                          needs a person
                        </Badge>
                      )}
                    </td>
                    <td className="pr-3 whitespace-nowrap">
                      {c.duration_seconds != null
                        ? `${c.duration_seconds}s (${c.billed_minutes ?? 0} min billed)`
                        : "—"}
                    </td>
                    <td className="max-w-md">{c.summary ?? c.failure_reason ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      {children}
    </div>
  );
}

const rupees = (s: string) => (s.trim() ? Number(s.replace(/[^\d.]/g, "")) : null);

/** What is wrong with the form, in words. The server refuses the same values, but its answer is a
 *  technical one that the screen hides as SX-9000. */
function formProblem(f: {
  phone: string;
  amountDue: string;
  settlementOffer: string;
  principalOutstanding: string;
  dueDate: string;
  borrowerName: string;
  lenderName: string;
  loanReference: string;
  loanAmount: string;
  emi: string;
}): string | null {
  const digits = f.phone.replace(/\D/g, "").length;
  if (digits < 10 || digits > 12 || f.phone.trim().length > 16)
    return "Enter one phone number, 10 digits.";
  const amount = f.amountDue.replace(/[^\d.]/g, "");
  if (f.amountDue.trim() && (!amount || !(Number(amount) <= 100_000_000)))
    return "Enter the amount due as a number, such as 5250.";
  const offer = Number(f.settlementOffer.replace(/[^\d.]/g, ""));
  if (f.settlementOffer.trim() && !(offer > 0))
    return "Enter the first settlement offer as a number, such as 4000.";
  if (offer > 0 && !(offer < Number(amount)))
    return "The first settlement offer must be less than the amount due.";
  const pos = Number(f.principalOutstanding.replace(/[^\d.]/g, ""));
  if (f.principalOutstanding.trim() && !(pos > 0 && pos <= 1_000_000_000))
    return "Enter the principal outstanding as a number, such as 185000.";
  for (const [what, s] of [
    ["loan amount", f.loanAmount],
    ["EMI", f.emi],
  ] as const) {
    const n = rupees(s);
    if (n !== null && !(n > 0 && n <= 100_000_000)) return `Enter the ${what} as a number.`;
  }
  if (f.dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(f.dueDate))
    return "Check the due date: the year must have 4 digits.";
  if (f.borrowerName.trim().length > 100 || f.lenderName.trim().length > 100)
    return "Keep the borrower and lender names under 100 letters.";
  if (f.loanReference.trim().length > 60) return "The loan ID is too long (60 characters at most).";
  return null;
}
