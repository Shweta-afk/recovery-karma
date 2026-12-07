import { createFileRoute, Link, useParams } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, ArrowLeft, FileText, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { HealthBadge, fmtAgo, fmtTalk } from "@/components/superadmin/usage-shared";
import { getAccessToken } from "@/lib/access-token";
import { createInvoiceRequest, getSalesClient } from "@/lib/sales-clients.server";
import {
  INVOICE_KIND_LABEL,
  INVOICE_STATE_LABEL,
  invoiceRequestProblem,
  type InvoiceState,
} from "@/lib/sales/client-rules";
import { stageLabel } from "@/lib/sales/sales-rules";
import { fmtDate, fmtDateTime } from "@/lib/sales/sales-store";

export const Route = createFileRoute("/sales/clients/$clientId")({
  head: () => ({ meta: [{ title: "Client · SamvadX Sales" }] }),
  component: SalesClientPage,
});

type Loaded = Awaited<ReturnType<typeof getSalesClient>>;

const inr = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

function StateBadge({ state }: { state: InvoiceState }) {
  const cls =
    state === "paid"
      ? "border-success/40 text-success"
      : state === "overdue"
        ? "border-destructive/40 text-destructive"
        : state === "part_paid"
          ? "border-amber-500/40 text-amber-600"
          : "text-muted-foreground";
  return (
    <Badge variant="outline" className={`text-[10px] ${cls}`}>
      {INVOICE_STATE_LABEL[state]}
    </Badge>
  );
}

function SalesClientPage() {
  const { clientId } = useParams({ from: "/sales/clients/$clientId" });
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);

  const reload = useCallback(async () => {
    try {
      const token = await getAccessToken();
      setData(await getSalesClient({ data: { accessToken: token, clientId } }));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [clientId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  if (error) {
    return (
      <div className="space-y-3 p-6">
        <div className="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          <AlertTriangle className="h-4 w-4" /> {error}
        </div>
        <Link
          to="/sales/clients"
          className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Clients
        </Link>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center text-sm text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading…
      </div>
    );
  }

  const { client, invoices, requests, leads, daily } = data;
  const cur = client.current;
  const prev = client.previous;
  const maxDay = Math.max(1, ...daily.map((d) => d.calls));
  const pending = requests.filter((r) => r.status === "pending");

  return (
    <div className="space-y-4 p-4 md:p-6">
      <Link
        to="/sales/clients"
        className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-3.5 w-3.5" /> Clients
      </Link>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight">{client.companyName}</h1>
            <HealthBadge health={client.health} />
          </div>
          <p className="text-xs text-muted-foreground">
            {client.subdomain ? `${client.subdomain}.samvadx.com · ` : ""}on SamvadX since{" "}
            {fmtDate(client.createdAt)} · last active {fmtAgo(client.lastActivityAt)}
          </p>
        </div>
        <Button size="sm" className="gap-1.5" onClick={() => setAsking(true)}>
          <FileText className="h-3.5 w-3.5" /> Request an invoice
        </Button>
      </header>

      <div className="grid grid-cols-2 gap-2 md:grid-cols-6">
        <Stat
          label="Calls (30 days)"
          value={cur.calls.toLocaleString("en-IN")}
          prev={prev.calls}
          now={cur.calls}
        />
        <Stat
          label="Contact rate"
          value={cur.calls ? `${Math.round((cur.contacts / cur.calls) * 100)}%` : "—"}
        />
        <Stat label="Talk time" value={fmtTalk(cur.talkSeconds)} />
        <Stat
          label="Active callers"
          value={String(cur.activeCallers)}
          prev={prev.activeCallers}
          now={cur.activeCallers}
        />
        <Stat
          label="Agent seats"
          value={`${client.agentSeats.used}${client.agentSeats.max ? ` / ${client.agentSeats.max}` : ""}`}
        />
        <Stat
          label="Insights lookups"
          value={cur.lookups.toLocaleString("en-IN")}
          prev={prev.lookups}
          now={cur.lookups}
        />
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Calls per day</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex h-28 items-end gap-[2px]">
            {daily.map((d) => (
              <div
                key={d.day}
                title={`${d.day}: ${d.calls} calls, ${d.lookups} lookups`}
                className="flex-1 rounded-t bg-primary/70"
                style={{ height: `${Math.max(2, (d.calls / maxDay) * 100)}%` }}
              />
            ))}
          </div>
          <div className="mt-1 flex justify-between text-[10px] text-muted-foreground">
            <span>{daily[0]?.day}</span>
            <span>{daily[daily.length - 1]?.day}</span>
          </div>
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Invoices</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <table className="w-full text-xs">
              <thead className="bg-muted/30 text-muted-foreground">
                <tr className="text-left">
                  <th className="px-3 py-2 font-medium">Number</th>
                  <th className="px-3 py-2 font-medium">For</th>
                  <th className="px-3 py-2 font-medium">Date</th>
                  <th className="px-3 py-2 font-medium">Due</th>
                  <th className="px-3 py-2 font-medium text-right">Amount</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {invoices.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-3 py-6 text-center text-muted-foreground">
                      No invoices yet.
                    </td>
                  </tr>
                ) : (
                  invoices.map((i) => (
                    <tr key={i.id}>
                      <td className="px-3 py-2 font-mono">{i.invoiceNumber}</td>
                      <td className="px-3 py-2">
                        {i.kindLabel}
                        {i.periodMonth ? ` · ${i.periodMonth}` : ""}
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">{fmtDate(i.issueDate)}</td>
                      <td className="px-3 py-2 text-muted-foreground">{fmtDate(i.dueDate)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{inr(i.total)}</td>
                      <td className="px-3 py-2">
                        <StateBadge state={i.state} />
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </CardContent>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Invoice requests</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-xs">
              {requests.length === 0 ? (
                <p className="text-muted-foreground">None yet.</p>
              ) : (
                requests.map((r) => (
                  <div key={r.id} className="rounded-md border border-border bg-muted/20 p-2">
                    <div className="flex items-center justify-between">
                      <span className="font-medium">
                        {INVOICE_KIND_LABEL[r.kind]}
                        {r.period_month ? ` · ${r.period_month}` : ""}
                        {r.amount != null ? ` · ${inr(Number(r.amount))}` : ""}
                      </span>
                      <Badge
                        variant="outline"
                        className={
                          r.status === "issued"
                            ? "border-success/40 text-success"
                            : r.status === "declined"
                              ? "border-destructive/40 text-destructive"
                              : ""
                        }
                      >
                        {r.status === "pending"
                          ? "Waiting"
                          : r.status === "issued"
                            ? "Issued"
                            : "Declined"}
                      </Badge>
                    </div>
                    <div className="text-muted-foreground">
                      {r.requested_by_name ?? "—"} · {fmtDateTime(r.created_at)}
                    </div>
                    {r.note && <div className="mt-1">{r.note}</div>}
                    {r.decision_note && (
                      <div className="mt-1 text-muted-foreground">Reply: {r.decision_note}</div>
                    )}
                  </div>
                ))
              )}
              {pending.length > 0 && (
                <p className="text-[11px] text-muted-foreground">
                  A superadmin has been emailed. You'll get an email when it's issued or declined.
                </p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Leads for this company</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1 text-xs">
              {leads.map((l) => (
                <Link
                  key={l.id}
                  to="/sales/leads/$id"
                  params={{ id: l.id }}
                  className="flex items-center justify-between rounded-md border border-border px-2 py-1.5 hover:bg-accent/40"
                >
                  <span>{l.company_name}</span>
                  <Badge variant="outline" className="text-[10px]">
                    {stageLabel(l.stage)}
                  </Badge>
                </Link>
              ))}
            </CardContent>
          </Card>
        </div>
      </div>

      <RequestDialog
        open={asking}
        onClose={() => setAsking(false)}
        clientId={clientId}
        company={client.companyName}
        onSaved={reload}
      />
    </div>
  );
}

function Stat({
  label,
  value,
  prev,
  now,
}: {
  label: string;
  value: string;
  prev?: number;
  now?: number;
}) {
  let trend: string | null = null;
  if (prev != null && now != null && prev > 0) {
    const pct = Math.round(((now - prev) / prev) * 100);
    trend = `${pct >= 0 ? "▲" : "▼"} ${Math.abs(pct)}% vs previous 30 days`;
  }
  return (
    <Card>
      <CardContent className="p-3">
        <div className="text-[11px] text-muted-foreground">{label}</div>
        <div className="text-lg font-bold">{value}</div>
        {trend && <div className="text-[10px] text-muted-foreground">{trend}</div>}
      </CardContent>
    </Card>
  );
}

function monthOptions(): string[] {
  const out: string[] = [];
  const d = new Date();
  for (let i = 0; i < 6; i++) {
    const m = new Date(d.getFullYear(), d.getMonth() - i, 1);
    out.push(`${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}

function RequestDialog({
  open,
  onClose,
  clientId,
  company,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  clientId: string;
  company: string;
  onSaved: () => Promise<void>;
}) {
  const months = monthOptions();
  const [kind, setKind] = useState<"setup" | "monthly" | "insights_topup" | "other">("monthly");
  const [amount, setAmount] = useState("");
  const [month, setMonth] = useState(months[0]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  async function save() {
    const amt = amount ? Number(amount) : null;
    const problem = invoiceRequestProblem({
      kind,
      amount: amt,
      periodMonth: kind === "monthly" ? month : null,
      note,
    });
    if (problem) {
      toast.error(problem);
      return;
    }
    setBusy(true);
    try {
      const token = await getAccessToken();
      const r = await createInvoiceRequest({
        data: {
          accessToken: token,
          clientId,
          kind,
          amount: amt,
          periodMonth: kind === "monthly" ? month : null,
          note: note.trim() || null,
        },
      });
      if (!r.ok) toast.error(r.error);
      else {
        toast.success("Request sent to the superadmins");
        setAmount("");
        setNote("");
        await onSaved();
        onClose();
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Request an invoice — {company}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <p className="text-xs text-muted-foreground">
            A superadmin checks it and issues the invoice. You'll be emailed when it's done.
          </p>
          <label className="block">
            <span className="mb-1 block text-xs text-muted-foreground">What is it for?</span>
            <Select value={kind} onValueChange={(v) => setKind(v as typeof kind)}>
              <SelectTrigger className="h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(["monthly", "setup", "insights_topup", "other"] as const).map((k) => (
                  <SelectItem key={k} value={k} className="text-xs">
                    {INVOICE_KIND_LABEL[k]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
          {kind === "monthly" && (
            <label className="block">
              <span className="mb-1 block text-xs text-muted-foreground">Month</span>
              <Select value={month} onValueChange={setMonth}>
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {months.map((m) => (
                    <SelectItem key={m} value={m} className="text-xs">
                      {m}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
          )}
          <label className="block">
            <span className="mb-1 block text-xs text-muted-foreground">
              Amount (₹){kind === "monthly" ? " — optional, the price list is used if blank" : ""}
            </span>
            <Input
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
              className="h-8 text-xs"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-muted-foreground">
              Note for the superadmin
            </span>
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={3}
              className="w-full rounded-md border border-input bg-background px-2 py-1 text-sm"
              placeholder="e.g. 25 seats agreed on the call; setup fee paid by NEFT on 28 Nov"
            />
          </label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={busy}>
            {busy && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}Send request
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
