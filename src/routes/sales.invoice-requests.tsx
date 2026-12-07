import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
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
import { getAccessToken } from "@/lib/access-token";
import {
  decideInvoiceRequest,
  invoicesForRequest,
  listInvoiceRequests,
  type SalesInvoiceRequestRow,
  type SalesInvoiceRow,
} from "@/lib/sales-clients.server";
import { INVOICE_KIND_LABEL, INVOICE_STATE_LABEL } from "@/lib/sales/client-rules";
import { fmtDate, fmtDateTime } from "@/lib/sales/sales-store";

export const Route = createFileRoute("/sales/invoice-requests")({
  head: () => ({ meta: [{ title: "Invoice requests · SamvadX Sales" }] }),
  component: InvoiceRequestsPage,
});

type Filter = "pending" | "issued" | "declined" | "all";
const inr = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

function InvoiceRequestsPage() {
  const [filter, setFilter] = useState<Filter>("pending");
  const [rows, setRows] = useState<SalesInvoiceRequestRow[]>([]);
  const [isSuperadmin, setIsSuperadmin] = useState(false);
  const [loading, setLoading] = useState(true);
  const [deciding, setDeciding] = useState<SalesInvoiceRequestRow | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const token = await getAccessToken();
      const r = await listInvoiceRequests({ data: { accessToken: token, status: filter } });
      setRows(r.requests);
      setIsSuperadmin(r.isSuperadmin);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return (
    <div className="space-y-4 p-4 md:p-6">
      <header>
        <h1 className="text-xl font-semibold tracking-tight">Invoice requests</h1>
        <p className="text-xs text-muted-foreground">
          {isSuperadmin
            ? "Requests from the sales team. Issue the invoice on Superadmin → Invoices, then mark the request issued here."
            : "Invoices you've asked for. Start a new one from a client's page."}
        </p>
      </header>

      <div className="flex w-fit gap-1 rounded-lg border border-border bg-muted/40 p-1">
        {(["pending", "issued", "declined", "all"] as Filter[]).map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFilter(f)}
            className={`rounded-md px-3 py-1 text-xs font-medium ${
              filter === f
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {f === "pending"
              ? "Waiting"
              : f === "issued"
                ? "Issued"
                : f === "declined"
                  ? "Declined"
                  : "All"}
          </button>
        ))}
      </div>

      <Card>
        <CardContent className="overflow-x-auto p-0">
          <table className="w-full text-xs">
            <thead className="bg-muted/30 text-muted-foreground">
              <tr className="text-left">
                <th className="px-3 py-2 font-medium">Asked</th>
                <th className="px-3 py-2 font-medium">Company</th>
                <th className="px-3 py-2 font-medium">For</th>
                <th className="px-3 py-2 font-medium text-right">Amount</th>
                <th className="px-3 py-2 font-medium">By</th>
                <th className="px-3 py-2 font-medium">Note</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {loading ? (
                <tr>
                  <td colSpan={8} className="px-3 py-8 text-center text-muted-foreground">
                    <Loader2 className="mr-2 inline h-4 w-4 animate-spin" /> Loading…
                  </td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-3 py-8 text-center text-muted-foreground">
                    Nothing here.
                  </td>
                </tr>
              ) : (
                rows.map((r) => (
                  <tr key={r.id} className="align-top">
                    <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                      {fmtDateTime(r.created_at)}
                    </td>
                    <td className="px-3 py-2">
                      <Link
                        to="/sales/clients/$clientId"
                        params={{ clientId: r.client_id! }}
                        className="font-medium hover:underline"
                      >
                        {r.company_name}
                      </Link>
                    </td>
                    <td className="px-3 py-2">
                      {INVOICE_KIND_LABEL[r.kind]}
                      {r.period_month ? ` · ${r.period_month}` : ""}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {r.amount != null ? inr(r.amount) : "—"}
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {r.requested_by_name ?? "—"}
                    </td>
                    <td className="max-w-[280px] px-3 py-2 text-muted-foreground">
                      {r.note ?? "—"}
                      {r.decision_note && (
                        <div className="mt-1 text-foreground">Reply: {r.decision_note}</div>
                      )}
                    </td>
                    <td className="px-3 py-2">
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
                            ? `Issued ${r.invoice_number ?? ""}`
                            : "Declined"}
                      </Badge>
                    </td>
                    <td className="px-3 py-2 text-right">
                      {isSuperadmin && r.status === "pending" && (
                        <Button size="sm" variant="outline" onClick={() => setDeciding(r)}>
                          Handle
                        </Button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <DecideDialog request={deciding} onClose={() => setDeciding(null)} onDone={reload} />
    </div>
  );
}

function DecideDialog({
  request,
  onClose,
  onDone,
}: {
  request: SalesInvoiceRequestRow | null;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const [invoices, setInvoices] = useState<SalesInvoiceRow[]>([]);
  const [invoiceId, setInvoiceId] = useState<string>("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!request) return;
    setInvoiceId("");
    setNote("");
    (async () => {
      try {
        const token = await getAccessToken();
        const r = await invoicesForRequest({ data: { accessToken: token, requestId: request.id } });
        setInvoices(r.invoices);
      } catch (e) {
        toast.error(e instanceof Error ? e.message : String(e));
      }
    })();
  }, [request]);

  if (!request) return null;

  async function decide(decision: "issued" | "declined") {
    if (!request) return;
    setBusy(true);
    try {
      const token = await getAccessToken();
      await decideInvoiceRequest({
        data: {
          accessToken: token,
          id: request.id,
          decision,
          invoiceId: decision === "issued" ? invoiceId || null : null,
          note: note.trim() || null,
        },
      });
      toast.success(
        decision === "issued" ? "Marked issued — the salesperson was emailed" : "Declined",
      );
      await onDone();
      onClose();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={!!request} onOpenChange={(v) => !v && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {request.company_name}: {INVOICE_KIND_LABEL[request.kind]}
            {request.period_month ? ` · ${request.period_month}` : ""}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          {request.note && (
            <p className="rounded-md border border-border bg-muted/30 p-2 text-xs">
              {request.note}
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            Issue the invoice first on Superadmin → Invoices → Make &amp; send. Then pick it here.
          </p>
          <label className="block">
            <span className="mb-1 block text-xs text-muted-foreground">The invoice you issued</span>
            <Select value={invoiceId} onValueChange={setInvoiceId}>
              <SelectTrigger className="h-8 text-xs">
                <SelectValue
                  placeholder={
                    invoices.length ? "Pick an invoice" : "No invoices for this company yet"
                  }
                />
              </SelectTrigger>
              <SelectContent>
                {invoices.map((i) => (
                  <SelectItem key={i.id} value={i.id} className="text-xs">
                    {i.invoiceNumber} · {i.kindLabel}
                    {i.periodMonth ? ` ${i.periodMonth}` : ""} · {fmtDate(i.issueDate)} · ₹
                    {i.total.toLocaleString("en-IN")} · {INVOICE_STATE_LABEL[i.state]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-muted-foreground">
              Note to the salesperson (needed to decline)
            </span>
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={2}
              className="w-full rounded-md border border-input bg-background px-2 py-1 text-sm"
            />
          </label>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => decide("declined")} disabled={busy}>
            Decline
          </Button>
          <Button onClick={() => decide("issued")} disabled={busy || !invoiceId}>
            {busy && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}Mark issued
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
