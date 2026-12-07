import { createFileRoute, Link, Outlet, useMatch } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, Loader2, Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { HealthBadge, fmtAgo, fmtTalk } from "@/components/superadmin/usage-shared";
import { getAccessToken } from "@/lib/access-token";
import { listSalesClients, type SalesClientRow } from "@/lib/sales-clients.server";

export const Route = createFileRoute("/sales/clients")({
  head: () => ({ meta: [{ title: "Clients · SamvadX Sales" }] }),
  component: SalesClientsLayout,
});

function SalesClientsLayout() {
  // /sales/clients/<id> renders the detail page in place of the list.
  const child = useMatch({ from: "/sales/clients/$clientId", shouldThrow: false });
  return child ? <Outlet /> : <SalesClientsPage />;
}

function SalesClientsPage() {
  const [rows, setRows] = useState<SalesClientRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");

  const reload = useCallback(async () => {
    try {
      const token = await getAccessToken();
      const r = await listSalesClients({ data: { accessToken: token } });
      setRows(r.clients);
      setError(null);
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      setError(m);
      toast.error(m);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const shown = useMemo(() => {
    const n = q.trim().toLowerCase();
    return n ? rows.filter((r) => r.companyName.toLowerCase().includes(n)) : rows;
  }, [rows, q]);

  const attention = rows.filter(
    (r) => r.health === "slowing" || r.health === "dormant" || r.overdueInvoices > 0,
  ).length;

  return (
    <div className="space-y-4 p-4 md:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Clients</h1>
          <p className="text-xs text-muted-foreground">
            Companies on SamvadX linked to your won leads — how much they use it (last 30 days) and
            their invoices. Usage counts only; no collections, wallets or payment details.
          </p>
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-muted-foreground" />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search"
            className="h-8 w-56 pl-7 text-xs"
          />
        </div>
      </header>

      {error && (
        <div className="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          <AlertTriangle className="h-4 w-4" /> {error}
        </div>
      )}

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Kpi label="Clients" value={rows.length} />
        <Kpi label="Active" value={rows.filter((r) => r.health === "active").length} />
        <Kpi label="Need attention" value={attention} warn={attention > 0} />
        <Kpi label="With unpaid invoices" value={rows.filter((r) => r.unpaidInvoices > 0).length} />
      </div>

      <Card>
        <CardContent className="overflow-x-auto p-0">
          <table className="w-full text-xs">
            <thead className="bg-muted/30 text-muted-foreground">
              <tr className="text-left">
                <th className="px-3 py-2 font-medium">Company</th>
                <th className="px-3 py-2 font-medium">Health</th>
                <th className="px-3 py-2 font-medium text-right">Calls</th>
                <th className="px-3 py-2 font-medium text-right">Contact rate</th>
                <th className="px-3 py-2 font-medium text-right">Talk time</th>
                <th className="px-3 py-2 font-medium text-right">Callers</th>
                <th className="px-3 py-2 font-medium text-right">Seats</th>
                <th className="px-3 py-2 font-medium text-right">Lookups</th>
                <th className="px-3 py-2 font-medium">Last active</th>
                <th className="px-3 py-2 font-medium">Invoices</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {loading ? (
                <tr>
                  <td colSpan={10} className="px-3 py-8 text-center text-muted-foreground">
                    <Loader2 className="mr-2 inline h-4 w-4 animate-spin" /> Loading…
                  </td>
                </tr>
              ) : shown.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-3 py-8 text-center text-muted-foreground">
                    No clients yet. When a lead is won, open it and use "Company on SamvadX" to link
                    it to its company.
                  </td>
                </tr>
              ) : (
                shown.map((c) => (
                  <tr key={c.clientId} className="hover:bg-accent/30">
                    <td className="px-3 py-2">
                      <Link
                        to="/sales/clients/$clientId"
                        params={{ clientId: c.clientId }}
                        className="font-medium text-foreground hover:underline"
                      >
                        {c.companyName}
                      </Link>
                    </td>
                    <td className="px-3 py-2">
                      <HealthBadge health={c.health} />
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {c.current.calls.toLocaleString("en-IN")}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {c.current.calls
                        ? `${Math.round((c.current.contacts / c.current.calls) * 100)}%`
                        : "—"}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {fmtTalk(c.current.talkSeconds)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{c.current.activeCallers}</td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {c.agentSeats.used}
                      {c.agentSeats.max ? `/${c.agentSeats.max}` : ""}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {c.current.lookups.toLocaleString("en-IN")}
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">{fmtAgo(c.lastActivityAt)}</td>
                    <td className="px-3 py-2">
                      {c.overdueInvoices > 0 ? (
                        <Badge variant="destructive" className="text-[10px]">
                          {c.overdueInvoices} overdue
                        </Badge>
                      ) : c.unpaidInvoices > 0 ? (
                        <Badge variant="outline" className="text-[10px]">
                          {c.unpaidInvoices} unpaid
                        </Badge>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}

function Kpi({ label, value, warn }: { label: string; value: number; warn?: boolean }) {
  return (
    <Card>
      <CardContent className="p-3">
        <div className="text-[11px] text-muted-foreground">{label}</div>
        <div className={`text-xl font-bold ${warn ? "text-amber-600" : ""}`}>{value}</div>
      </CardContent>
    </Card>
  );
}
