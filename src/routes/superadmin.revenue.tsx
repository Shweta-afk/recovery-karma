import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Building2,
  CalendarClock,
  FileText,
  IndianRupee,
  Loader2,
  Lock,
  Receipt,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { changeRevenuePassword, unlockRevenue } from "@/lib/revenue-lock.server";
import { isRevenueLocked, readRevenueUnlock, saveRevenueUnlock } from "@/lib/revenue-lock";
import { getAccessToken } from "@/lib/access-token";
import { getRevenueReport, type RevenueReportResponse } from "@/lib/revenue-report.server";
import { AGEING_BUCKETS, type RevenueReport } from "@/lib/revenue-report";
import {
  INVOICE_KIND_LABEL,
  PAYMENT_METHOD_LABEL,
  type InvoiceKind,
  type PaymentMethod,
} from "@/lib/invoice-math";
import type { CompanyUsage } from "@/lib/platform-usage";
import { boundedRange, rangeLabel } from "@/lib/superadmin-range";
import { downloadXlsx, reportFilename, type XlsxSheet } from "@/lib/xlsx-export";
import {
  ExcelButton,
  Explained,
  fmtInt,
  fmtMoney,
  Kpi,
  SuperadminDateFilter,
  usePlatformUsage,
} from "@/components/superadmin/usage-shared";
import { InfoTip, PageGuide } from "@/components/superadmin/help";

export const Route = createFileRoute("/superadmin/revenue")({
  head: () => ({
    meta: [
      { title: "Revenue · SamvadX Platform" },
      {
        name: "description",
        content:
          "What SamvadX has billed companies, what has been received, what is owed, GST by month, Insights margin and seat upsells.",
      },
    ],
  }),
  component: SuperadminRevenuePage,
});

const kindLabel = (k: string) => INVOICE_KIND_LABEL[k as InvoiceKind] ?? k;
const monthLabel = (m: string) =>
  new Date(`${m}-01T12:00:00Z`).toLocaleDateString("en-IN", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
/** A company at or above this share of a seat cap is an upsell conversation. */
const SEAT_UPSELL_RATIO = 0.9;

function useRevenue(
  range: { from: string; to: string },
  revenueToken: string,
  onLocked: () => void,
) {
  const [res, setRes] = useState<RevenueReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const requestId = useRef(0);
  const load = useCallback(async () => {
    const id = ++requestId.current;
    setLoading(true);
    try {
      const accessToken = await getAccessToken();
      const r = await getRevenueReport({
        data: {
          accessToken,
          revenueToken,
          from: range.from || undefined,
          to: range.to || undefined,
        },
      });
      if (id === requestId.current) setRes(r);
    } catch (e) {
      if (isRevenueLocked(e)) {
        onLocked();
        return;
      }
      if (id === requestId.current) {
        toast.error(e instanceof Error ? e.message : "Could not load revenue");
      }
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [range, revenueToken, onLocked]);
  useEffect(() => {
    load();
  }, [load]);
  return { res, loading };
}

import { ListSearch, useListSearch } from "@/components/superadmin/list-search";

// Revenue is behind its own password (user, 2026-12-22): nothing on this page loads until the
// server accepts it. The server refuses the revenue figures without the unlock, whatever the browser does.
function SuperadminRevenuePage() {
  const [token, setToken] = useState<string | null>(() =>
    typeof window === "undefined" ? null : readRevenueUnlock(),
  );
  const lock = useCallback(() => {
    saveRevenueUnlock(null);
    setToken(null);
  }, []);
  // Ends the unlock in this tab when it expires, even if the page stays open.
  useEffect(() => {
    if (!token) return;
    const t = setInterval(() => {
      if (!readRevenueUnlock()) lock();
    }, 60_000);
    return () => clearInterval(t);
  }, [token, lock]);
  if (!token) {
    return (
      <RevenueLockScreen
        onUnlocked={(u) => {
          saveRevenueUnlock(u);
          setToken(u.token);
        }}
      />
    );
  }
  return (
    <RevenueContent
      token={token}
      onLock={lock}
      onRelocked={(u) => {
        saveRevenueUnlock(u);
        setToken(u.token);
      }}
    />
  );
}

function RevenueLockScreen({
  onUnlocked,
}: {
  onUnlocked: (u: { token: string; expiresAt: number }) => void;
}) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="mx-auto mt-16 max-w-sm">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            <Lock className="h-4 w-4" /> Revenue is password-protected
          </CardTitle>
        </CardHeader>
        <CardContent>
          <form
            className="space-y-3"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!password) return;
              setBusy(true);
              setError(null);
              try {
                const accessToken = await getAccessToken();
                const u = await unlockRevenue({ data: { accessToken, password } });
                setPassword("");
                onUnlocked(u);
              } catch (err) {
                setError(err instanceof Error ? err.message : "Could not unlock");
              } finally {
                setBusy(false);
              }
            }}
          >
            <p className="text-sm text-muted-foreground">
              Enter the Revenue password. It stays open in this tab for 2 hours.
            </p>
            <Input
              type="password"
              autoFocus
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Password"
            />
            {error && <p className="text-sm text-destructive">{error}</p>}
            <Button type="submit" className="w-full" disabled={busy || !password}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Open Revenue
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

function ChangeRevenuePasswordDialog({
  open,
  onOpenChange,
  onChanged,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onChanged: (u: { token: string; expiresAt: number }) => void;
}) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const mismatch = again.length > 0 && next !== again;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Change the Revenue password</DialogTitle>
        </DialogHeader>
        <div className="space-y-2">
          <Input
            type="password"
            placeholder="Current password"
            autoComplete="current-password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
          />
          <Input
            type="password"
            placeholder="New password (at least 10 characters)"
            autoComplete="new-password"
            value={next}
            onChange={(e) => setNext(e.target.value)}
          />
          <Input
            type="password"
            placeholder="New password again"
            autoComplete="new-password"
            value={again}
            onChange={(e) => setAgain(e.target.value)}
          />
          {mismatch && <p className="text-sm text-destructive">The new passwords don't match.</p>}
          <p className="text-xs text-muted-foreground">
            Everyone who has Revenue open is locked out and needs the new password.
          </p>
        </div>
        <DialogFooter>
          <Button
            disabled={busy || !current || next.length < 10 || next !== again}
            onClick={async () => {
              setBusy(true);
              try {
                const accessToken = await getAccessToken();
                const u = await changeRevenuePassword({ data: { accessToken, current, next } });
                toast.success("Revenue password changed");
                setCurrent("");
                setNext("");
                setAgain("");
                onOpenChange(false);
                onChanged(u);
              } catch (err) {
                toast.error(err instanceof Error ? err.message : "Could not change the password");
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Change password
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RevenueContent({
  token,
  onLock,
  onRelocked,
}: {
  token: string;
  onLock: () => void;
  onRelocked: (u: { token: string; expiresAt: number }) => void;
}) {
  const [changing, setChanging] = useState(false);
  const { range, setRange, report: usage, loading: usageLoading } = usePlatformUsage();
  const { res, loading } = useRevenue(range, token, onLock);
  const revenue = res?.available ? res.report : null;
  const bounded = boundedRange(range);

  const insights = useMemo(
    () =>
      (usage?.companies ?? [])
        .filter((c) => c.current.lookups > 0)
        .map((c) => ({
          c,
          margin: c.current.insightsCharged - c.current.insightsActualCost,
        }))
        .sort((a, b) => a.margin - b.margin),
    [usage],
  );
  const seatUpsell = useMemo(
    () =>
      (usage?.companies ?? [])
        .filter((c) => c.status === "approved")
        .flatMap((c) =>
          (
            [
              ["Agents", c.agentSeats],
              ["Managers", c.managerSeats],
            ] as const
          )
            .filter(([, s]) => s.max && s.max > 0 && s.used >= s.max * SEAT_UPSELL_RATIO)
            .map(([label, s]) => ({ c, label, used: s.used, max: s.max! })),
        )
        .sort((a, b) => b.used / b.max - a.used / a.max),
    [usage],
  );

  const exportAll = async () => {
    const sheets: XlsxSheet[] = [];
    if (revenue) {
      sheets.push(
        {
          name: "Summary",
          headers: ["Measure", "Invoices", "Amount (₹)"],
          rows: [
            ["Billed (incl. GST)", revenue.billed.count, revenue.billed.total],
            ["  of which taxable value", "", revenue.billed.taxable],
            ["  of which GST", "", revenue.billed.gst],
            ["Credit notes issued", revenue.credited.count, revenue.credited.total],
            ["Net billed (after credit notes)", "", revenue.netBilled],
            [
              "Received (by date the money arrived)",
              revenue.received.count,
              revenue.received.total,
            ],
            [
              `Outstanding as of ${revenue.today}`,
              revenue.outstanding.count,
              revenue.outstanding.total,
            ],
            ["  of which overdue", revenue.overdue.count, revenue.overdue.total],
            ...AGEING_BUCKETS.map((b) => [
              `  ${b.label}`,
              revenue.ageing[b.key].count,
              revenue.ageing[b.key].total,
            ]),
          ],
        },
        {
          name: "By company",
          headers: [
            "Company",
            "Billed invoices",
            "Billed (₹)",
            "Credit notes",
            "Credited (₹)",
            "Payments",
            "Received (₹)",
            "Outstanding invoices",
            "Outstanding (₹)",
            "Oldest overdue (days)",
          ],
          rows: revenue.byCompany.map((c) => [
            c.companyName,
            c.billed.count,
            c.billed.total,
            c.credited.count,
            c.credited.total,
            c.received.count,
            c.received.total,
            c.outstanding.count,
            c.outstanding.total,
            c.oldestOverdueDays,
          ]),
        },
        {
          name: "GST by month",
          headers: [
            "Month",
            "Invoices",
            "Cancelled",
            "Credit notes",
            "Invoices' taxable value (₹)",
            "Less credit notes (₹)",
            "Net taxable value (₹)",
            "Net CGST (₹)",
            "Net SGST (₹)",
            "Net IGST (₹)",
            "Net total (₹)",
          ],
          rows: revenue.gstMonthly.map((m) => [
            m.month,
            m.invoices,
            m.cancelled,
            m.creditNotes,
            m.invoiceTaxable,
            m.creditTaxable,
            m.taxable,
            m.cgst,
            m.sgst,
            m.igst,
            m.total,
          ]),
        },
        {
          name: "Invoice register",
          headers: [
            "Invoice no.",
            "Invoice date",
            "Due date",
            "Type",
            "Company",
            "Recipient (legal name)",
            "Recipient GSTIN",
            "Place of supply",
            "Taxable value (₹)",
            "CGST (₹)",
            "SGST (₹)",
            "IGST (₹)",
            "Total (₹)",
            "Status",
            "Paid on",
          ],
          rows: revenue.register.map((i) => [
            i.invoiceNumber,
            i.issueDate,
            i.dueDate,
            kindLabel(i.kind),
            i.companyName,
            i.recipientName,
            i.recipientGstin ?? "",
            i.placeOfSupply,
            i.taxable,
            i.cgst,
            i.sgst,
            i.igst,
            i.total,
            i.status,
            i.paidAt ? i.paidAt.slice(0, 10) : "",
          ]),
        },
        {
          name: "Unpaid invoices",
          headers: [
            "Invoice no.",
            "Company",
            "Invoice date",
            "Due date",
            "Days overdue",
            "Invoice total (₹)",
            "Still owed (₹)",
          ],
          rows: revenue.unpaid.map((i) => [
            i.invoiceNumber,
            i.companyName,
            i.issueDate,
            i.dueDate,
            Math.max(0, i.daysOverdue),
            i.total,
            i.due,
          ]),
        },
        {
          name: "Credit notes",
          headers: [
            "Credit note no.",
            "Date",
            "Against invoice",
            "Company",
            "Recipient (legal name)",
            "Recipient GSTIN",
            "Reason",
            "Taxable value (₹)",
            "CGST (₹)",
            "SGST (₹)",
            "IGST (₹)",
            "Total (₹)",
          ],
          rows: revenue.creditRegister.map((c) => [
            c.number,
            c.issueDate,
            c.invoiceNumber,
            c.companyName,
            c.recipientName,
            c.recipientGstin ?? "",
            c.reason,
            c.taxable,
            c.cgst,
            c.sgst,
            c.igst,
            c.total,
          ]),
        },
        {
          name: "Payments received",
          headers: ["Received on", "Company", "Invoice", "Amount (₹)", "Method", "Reference"],
          rows: revenue.receipts.map((p) => [
            p.receivedOn,
            p.companyName,
            p.invoiceNumber,
            p.amount,
            PAYMENT_METHOD_LABEL[p.method as PaymentMethod] ?? p.method,
            p.reference ?? "",
          ]),
        },
      );
    }
    sheets.push(
      {
        name: "Insights margin",
        headers: [
          "Company",
          "Lookups",
          "Billed (₹)",
          "ProfileX cost (₹)",
          "Margin (₹)",
          "Margin %",
        ],
        rows: insights.map(({ c, margin }) => [
          c.companyName,
          c.current.lookups,
          +c.current.insightsCharged.toFixed(2),
          +c.current.insightsActualCost.toFixed(2),
          +margin.toFixed(2),
          c.current.insightsCharged ? Math.round((margin / c.current.insightsCharged) * 100) : "",
        ]),
      },
      {
        name: "Seat upsell",
        headers: ["Company", "Seat type", "Used", "Cap", "Usage %"],
        rows: seatUpsell.map((s) => [
          s.c.companyName,
          s.label,
          s.used,
          s.max,
          Math.round((s.used / s.max) * 100),
        ]),
      },
    );
    await downloadXlsx(reportFilename("revenue", bounded), sheets);
  };

  const insightsTotals = insights.reduce(
    (t, { c, margin }) => ({
      billed: t.billed + c.current.insightsCharged,
      cost: t.cost + c.current.insightsActualCost,
      margin: t.margin + margin,
    }),
    { billed: 0, cost: 0, margin: 0 },
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">Revenue</h1>
            <Badge variant="secondary">Superadmin</Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            What SamvadX billed companies, what came in and what is still owed —{" "}
            {rangeLabel(bounded)}. Outstanding and overdue are as of today, whatever the dates.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SuperadminDateFilter value={range} onChange={setRange} />
          <ExcelButton disabled={!res || !usage} onExport={exportAll} />
          <Button variant="outline" size="sm" onClick={() => setChanging(true)}>
            Change password
          </Button>
          <Button variant="outline" size="sm" onClick={onLock}>
            <Lock className="mr-1 h-3.5 w-3.5" /> Lock
          </Button>
        </div>
      </div>
      <ChangeRevenuePasswordDialog
        open={changing}
        onOpenChange={setChanging}
        onChanged={onRelocked}
      />

      <PageGuide page="revenue" />

      {!res ? (
        <div className="flex items-center gap-2 py-8 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading revenue…
        </div>
      ) : !res.available ? (
        <Card className="border-amber-400/40">
          <CardContent className="flex items-start gap-2 p-4 text-xs text-muted-foreground">
            <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0 text-amber-500" />
            <div>
              <div className="font-medium text-foreground">
                Invoice figures aren't available yet
              </div>
              {res.reason} Billed, received, outstanding and GST figures appear here once it is.
              Insights margin and seat upsells below don't depend on it.
            </div>
          </CardContent>
        </Card>
      ) : (
        revenue && <InvoiceSections revenue={revenue} loading={loading} />
      )}

      <div className="grid gap-6 lg:grid-cols-5">
        <Card className="lg:col-span-3">
          <CardHeader className="border-b border-border pb-3">
            <CardTitle className="flex items-center gap-2 text-sm font-semibold">
              <Sparkles className="h-4 w-4 text-primary" />
              Insights margin by company
              <InfoTip k="insightsMargin" />
            </CardTitle>
            <p className="mt-0.5 text-xs text-muted-foreground">
              What each company's wallet was charged vs what ProfileX bills us. A negative margin
              means that company's rate card is below our cost. Lowest margin first.
            </p>
          </CardHeader>
          <CardContent className="pt-4">
            {!usage ? (
              <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
            ) : insights.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted-foreground">
                No Insights lookups in this period.
              </p>
            ) : (
              <div className={`overflow-x-auto ${usageLoading ? "opacity-60" : ""}`}>
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-border text-left text-muted-foreground">
                      <th className="py-2 pr-4 font-medium">Company</th>
                      <th className="py-2 pr-4 font-medium text-right">Lookups</th>
                      <th className="py-2 pr-4 font-medium text-right">Billed</th>
                      <th className="py-2 pr-4 font-medium text-right">
                        <Explained k="profilexCost">ProfileX cost</Explained>
                      </th>
                      <th className="py-2 pr-4 font-medium text-right">Margin</th>
                    </tr>
                  </thead>
                  <tbody>
                    {insights.map(({ c, margin }) => (
                      <InsightsRow key={c.clientId} c={c} margin={margin} />
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-border font-medium text-foreground">
                      <td className="py-2 pr-4">Total</td>
                      <td className="py-2 pr-4 text-right">
                        {fmtInt(insights.reduce((n, { c }) => n + c.current.lookups, 0))}
                      </td>
                      <td className="py-2 pr-4 text-right">{fmtMoney(insightsTotals.billed)}</td>
                      <td className="py-2 pr-4 text-right">{fmtMoney(insightsTotals.cost)}</td>
                      <td
                        className={`py-2 pr-4 text-right ${insightsTotals.margin < 0 ? "text-destructive" : "text-emerald-600"}`}
                      >
                        {fmtMoney(insightsTotals.margin)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader className="border-b border-border pb-3">
            <CardTitle className="flex items-center gap-2 text-sm font-semibold">
              <Lock className="h-4 w-4 text-primary" />
              Seat upsell
              <InfoTip k="seatUpsell" />
            </CardTitle>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Companies using 90% or more of a seat limit — ready for a bigger plan. Current seats,
              not tied to the dates above.
            </p>
          </CardHeader>
          <CardContent className="space-y-2 pt-4">
            {!usage ? (
              <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
            ) : seatUpsell.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted-foreground">
                No company is near its seat limit.
              </p>
            ) : (
              seatUpsell.map((s) => (
                <Link
                  key={`${s.c.clientId}-${s.label}`}
                  to="/superadmin/companies/$clientId"
                  params={{ clientId: s.c.clientId }}
                  search={{ tab: "billing" }}
                  className="block rounded-lg border border-border px-3 py-2 hover:bg-accent/50"
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-foreground">{s.c.companyName}</span>
                    <span
                      className={
                        s.used >= s.max ? "font-semibold text-destructive" : "text-amber-600"
                      }
                    >
                      {s.used} / {s.max} {s.label.toLowerCase()}
                    </span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                    <div
                      className={`h-full rounded-full ${s.used >= s.max ? "bg-destructive" : "bg-amber-500"}`}
                      style={{ width: `${Math.min(100, (s.used / s.max) * 100)}%` }}
                    />
                  </div>
                </Link>
              ))
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function InsightsRow({ c, margin }: { c: CompanyUsage; margin: number }) {
  const pct = c.current.insightsCharged ? margin / c.current.insightsCharged : null;
  return (
    <tr className="border-b border-border last:border-0">
      <td className="py-2 pr-4">
        <Link
          to="/superadmin/companies/$clientId"
          params={{ clientId: c.clientId }}
          className="font-medium text-foreground hover:underline"
        >
          {c.companyName}
        </Link>
        {margin < 0 && (
          <span className="ml-2 inline-flex items-center gap-1">
            <Badge variant="destructive" className="text-[10px]">
              Losing money
            </Badge>
            <InfoTip k="losingMoney" />
          </span>
        )}
      </td>
      <td className="py-2 pr-4 text-right">{fmtInt(c.current.lookups)}</td>
      <td className="py-2 pr-4 text-right">{fmtMoney(c.current.insightsCharged)}</td>
      <td className="py-2 pr-4 text-right">{fmtMoney(c.current.insightsActualCost)}</td>
      <td
        className={`py-2 pr-4 text-right font-medium ${margin < 0 ? "text-destructive" : "text-emerald-600"}`}
      >
        {fmtMoney(margin)}
        {pct !== null && (
          <span className="ml-1 text-[10px] text-muted-foreground">({Math.round(pct * 100)}%)</span>
        )}
      </td>
    </tr>
  );
}

function InvoiceSections({ revenue, loading }: { revenue: RevenueReport; loading: boolean }) {
  const companySearch = useListSearch(revenue.byCompany, (c) => c.companyName);
  const iconCls = "h-3.5 w-3.5";
  const maxAgeing = Math.max(1, ...AGEING_BUCKETS.map((b) => revenue.ageing[b.key].total));
  return (
    <div className={`space-y-6 ${loading ? "opacity-60" : ""}`}>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi
          icon={<Receipt className={iconCls} />}
          label="Billed"
          hint="billed"
          value={fmtMoney(revenue.billed.total)}
          sub={
            revenue.credited.count
              ? `${revenue.billed.count} invoice(s) · less ${fmtMoney(revenue.credited.total)} credit notes = ${fmtMoney(revenue.netBilled)}`
              : `${revenue.billed.count} invoice(s) · GST ${fmtMoney(revenue.billed.gst)}`
          }
        />
        <Kpi
          icon={<IndianRupee className={iconCls} />}
          label="Received"
          hint="received"
          value={fmtMoney(revenue.received.total)}
          sub={`${revenue.received.count} payment(s) that arrived in this period`}
        />
        <Kpi
          icon={<TrendingUp className={iconCls} />}
          label="Outstanding now"
          hint="outstanding"
          value={fmtMoney(revenue.outstanding.total)}
          sub={`still owed on ${revenue.outstanding.count} invoice(s), after payments and credit notes`}
        />
        <Kpi
          icon={<CalendarClock className={iconCls} />}
          label="Overdue now"
          hint="overdue"
          value={fmtMoney(revenue.overdue.total)}
          sub={`${revenue.overdue.count} past their due date`}
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-5">
        <Card className="lg:col-span-2">
          <CardHeader className="border-b border-border pb-3">
            <CardTitle className="flex items-center gap-2 text-sm font-semibold">
              <CalendarClock className="h-4 w-4 text-primary" />
              How long it's been owed
              <InfoTip k="ageing" />
            </CardTitle>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Unpaid invoices by days past their due date, as of {revenue.today}.
            </p>
          </CardHeader>
          <CardContent className="space-y-3 pt-4">
            {AGEING_BUCKETS.map((b) => {
              const m = revenue.ageing[b.key];
              return (
                <div key={b.key} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-muted-foreground">{b.label}</span>
                    <span className="font-medium text-foreground">
                      {fmtMoney(m.total)}
                      <span className="ml-1 text-[10px] font-normal text-muted-foreground">
                        ({m.count})
                      </span>
                    </span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                    <div
                      className={`h-full rounded-full ${b.key === "notDue" ? "bg-primary" : b.key === "d1_30" ? "bg-amber-500" : "bg-destructive"}`}
                      style={{ width: `${(m.total / maxAgeing) * 100}%` }}
                    />
                  </div>
                </div>
              );
            })}
            {revenue.byKind.length > 0 && (
              <div className="border-t border-border pt-3 text-[11px] text-muted-foreground">
                Billed this period:{" "}
                {revenue.byKind
                  .map((k) => `${kindLabel(k.kind)} ${fmtMoney(k.billed.total)}`)
                  .join(" · ")}
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-3">
          <CardHeader className="border-b border-border pb-3">
            <CardTitle className="flex items-center gap-2 text-sm font-semibold">
              <Building2 className="h-4 w-4 text-primary" />
              By company
            </CardTitle>
            <ListSearch
              query={companySearch.query}
              setQuery={companySearch.setQuery}
              placeholder="Search company…"
              shown={companySearch.shown.length}
              total={revenue.byCompany.length}
            />
          </CardHeader>
          <CardContent className="pt-4">
            {revenue.byCompany.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted-foreground">
                No invoices billed, paid or outstanding in this period.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-border text-left text-muted-foreground">
                      <th className="py-2 pr-4 font-medium">Company</th>
                      <th className="py-2 pr-4 font-medium text-right">Billed</th>
                      <th className="py-2 pr-4 font-medium text-right">Credited</th>
                      <th className="py-2 pr-4 font-medium text-right">Received</th>
                      <th className="py-2 pr-4 font-medium text-right">
                        <Explained k="outstanding">Outstanding</Explained>
                      </th>
                      <th className="py-2 pr-4 font-medium text-right">
                        <Explained k="oldestOverdue">Oldest overdue</Explained>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {companySearch.shown.map((c) => (
                      <tr key={c.clientId} className="border-b border-border last:border-0">
                        <td className="py-2 pr-4">
                          <Link
                            to="/superadmin/companies/$clientId"
                            params={{ clientId: c.clientId }}
                            search={{ tab: "billing" }}
                            className="font-medium text-foreground hover:underline"
                          >
                            {c.companyName}
                          </Link>
                        </td>
                        <td className="py-2 pr-4 text-right">{fmtMoney(c.billed.total)}</td>
                        <td className="py-2 pr-4 text-right text-muted-foreground">
                          {c.credited.total ? `− ${fmtMoney(c.credited.total)}` : "—"}
                        </td>
                        <td className="py-2 pr-4 text-right">{fmtMoney(c.received.total)}</td>
                        <td className="py-2 pr-4 text-right font-medium text-foreground">
                          {fmtMoney(c.outstanding.total)}
                        </td>
                        <td
                          className={`py-2 pr-4 text-right ${c.oldestOverdueDays > 30 ? "text-destructive" : c.oldestOverdueDays > 0 ? "text-amber-600" : "text-muted-foreground"}`}
                        >
                          {c.oldestOverdueDays > 0 ? `${c.oldestOverdueDays} days` : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="border-b border-border pb-3">
          <CardTitle className="flex items-center gap-2 text-sm font-semibold">
            <FileText className="h-4 w-4 text-primary" />
            GST summary by month
            <InfoTip k="gstSummary" />
          </CardTitle>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Invoices by invoice date, less credit notes in the month they were issued; cancelled
            invoices are excluded. The Excel download adds the invoice and credit note registers
            with recipient GSTINs for filing.
          </p>
        </CardHeader>
        <CardContent className="pt-4">
          {revenue.gstMonthly.length === 0 ? (
            <p className="py-4 text-center text-xs text-muted-foreground">
              No invoices issued in this period.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-border text-left text-muted-foreground">
                    <th className="py-2 pr-4 font-medium">Month</th>
                    <th className="py-2 pr-4 font-medium text-right">Invoices</th>
                    <th className="py-2 pr-4 font-medium text-right">Credit notes</th>
                    <th className="py-2 pr-4 font-medium text-right">Net taxable value</th>
                    <th className="py-2 pr-4 font-medium text-right">CGST</th>
                    <th className="py-2 pr-4 font-medium text-right">SGST</th>
                    <th className="py-2 pr-4 font-medium text-right">IGST</th>
                    <th className="py-2 pr-4 font-medium text-right">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {revenue.gstMonthly.map((m) => (
                    <tr key={m.month} className="border-b border-border last:border-0">
                      <td className="py-2 pr-4 font-medium text-foreground">
                        {monthLabel(m.month)}
                        {m.cancelled > 0 && (
                          <span className="ml-1 text-[10px] font-normal text-muted-foreground">
                            ({m.cancelled} cancelled)
                          </span>
                        )}
                      </td>
                      <td className="py-2 pr-4 text-right">{m.invoices}</td>
                      <td className="py-2 pr-4 text-right text-muted-foreground">
                        {m.creditNotes ? `${m.creditNotes} (− ${fmtMoney(m.creditTaxable)})` : "—"}
                      </td>
                      <td className="py-2 pr-4 text-right">{fmtMoney(m.taxable)}</td>
                      <td className="py-2 pr-4 text-right">{fmtMoney(m.cgst)}</td>
                      <td className="py-2 pr-4 text-right">{fmtMoney(m.sgst)}</td>
                      <td className="py-2 pr-4 text-right">{fmtMoney(m.igst)}</td>
                      <td className="py-2 pr-4 text-right font-medium text-foreground">
                        {fmtMoney(m.total)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
