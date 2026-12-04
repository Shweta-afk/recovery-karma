// "Company on SamvadX" on a lead's page (2026-11-29): link a won lead to its company so it shows
// on Clients with usage and invoices.

import { Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Building2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { getAccessToken } from "@/lib/access-token";
import { linkLeadToClient, listCompaniesForLinking } from "@/lib/sales-clients.server";
import type { SalesLeadRow } from "@/lib/sales.server";

export function LeadClientLinkCard({
  lead,
  canEdit,
  onChanged,
}: {
  lead: SalesLeadRow;
  canEdit: boolean;
  onChanged: () => Promise<void>;
}) {
  const [companies, setCompanies] = useState<{ id: string; company_name: string }[]>([]);
  const [picking, setPicking] = useState(false);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!picking && !lead.client_id) return;
    (async () => {
      try {
        const token = await getAccessToken();
        const r = await listCompaniesForLinking({ data: { accessToken: token } });
        setCompanies(r.companies);
      } catch (e) {
        toast.error(e instanceof Error ? e.message : String(e));
      }
    })();
  }, [picking, lead.client_id]);

  const linked = companies.find((c) => c.id === lead.client_id);
  const matches = useMemo(() => {
    const n = (q || lead.company_name).trim().toLowerCase().split(/\s+/)[0] ?? "";
    const list = n ? companies.filter((c) => c.company_name.toLowerCase().includes(n)) : companies;
    return (list.length ? list : companies).slice(0, 12);
  }, [companies, q, lead.company_name]);

  async function link(clientId: string | null) {
    setBusy(true);
    try {
      const token = await getAccessToken();
      await linkLeadToClient({ data: { accessToken: token, leadId: lead.id, clientId } });
      setPicking(false);
      await onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  // Only worth showing once the lead is far enough along to become a client.
  if (!lead.client_id && !["proposal", "negotiation", "won"].includes(lead.stage)) return null;

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Building2 className="h-4 w-4" /> Company on SamvadX
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-xs">
        {lead.client_id ? (
          <>
            <Link
              to="/sales/clients/$clientId"
              params={{ clientId: lead.client_id }}
              className="block rounded-md border border-border px-2 py-1.5 font-medium hover:bg-accent/40"
            >
              {linked?.company_name ?? "Linked company"} →
            </Link>
            {canEdit && (
              <button
                type="button"
                onClick={() => link(null)}
                className="text-muted-foreground hover:text-destructive"
              >
                Unlink
              </button>
            )}
          </>
        ) : !picking ? (
          <>
            <p className="text-muted-foreground">
              Once they sign up, link this lead to their company to see usage and invoices on
              Clients.
            </p>
            {canEdit && (
              <Button size="sm" variant="outline" onClick={() => setPicking(true)}>
                Link to a company
              </Button>
            )}
          </>
        ) : (
          <div className="space-y-2">
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search companies"
              className="h-8 text-xs"
            />
            <div className="max-h-56 space-y-1 overflow-y-auto">
              {companies.length === 0 ? (
                <div className="text-muted-foreground">
                  <Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" /> Loading…
                </div>
              ) : (
                matches.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    disabled={busy}
                    onClick={() => link(c.id)}
                    className="block w-full rounded-md border border-border px-2 py-1.5 text-left hover:bg-accent/40"
                  >
                    {c.company_name}
                  </button>
                ))
              )}
            </div>
            <Button size="sm" variant="outline" onClick={() => setPicking(false)}>
              Cancel
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
