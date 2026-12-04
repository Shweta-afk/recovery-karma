import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Loader2, Mail, Send, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { getAccessToken } from "@/lib/access-token";
import {
  listCampaigns,
  listSalesClients,
  previewCampaign,
  sendCampaign,
  type SalesCampaignRow,
  type SalesClientRow,
} from "@/lib/sales-clients.server";
import { campaignProblem, personalise } from "@/lib/sales/client-rules";
import { SALES_STAGES, stageLabel, type SalesStage } from "@/lib/sales/sales-rules";
import { fmtDateTime } from "@/lib/sales/sales-store";

export const Route = createFileRoute("/sales/updates")({
  head: () => ({ meta: [{ title: "Updates · SamvadX Sales" }] }),
  component: SalesUpdatesPage,
});

type AudienceKind = "clients" | "leads";

function SalesUpdatesPage() {
  const [kind, setKind] = useState<AudienceKind>("clients");
  const [clients, setClients] = useState<SalesClientRow[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [stages, setStages] = useState<Set<SalesStage>>(
    new Set(["contacted", "demo_done", "proposal"]),
  );
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("Hello {{name}},\n\n\n\nRegards,\nSamvadX team");
  const [preview, setPreview] = useState<{
    count: number;
    skippedUnsubscribed: number;
    sample: { email: string; name: string | null; company: string | null }[];
  } | null>(null);
  const [checking, setChecking] = useState(false);
  const [sending, setSending] = useState(false);
  const [campaigns, setCampaigns] = useState<SalesCampaignRow[]>([]);

  const audience = useMemo(
    () =>
      kind === "clients"
        ? ({ kind: "clients", clientIds: [...picked] } as const)
        : ({ kind: "leads", stages: [...stages] } as const),
    [kind, picked, stages],
  );

  const loadCampaigns = useCallback(async () => {
    try {
      const token = await getAccessToken();
      const r = await listCampaigns({ data: { accessToken: token } });
      setCampaigns(r.campaigns);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const token = await getAccessToken();
        const r = await listSalesClients({ data: { accessToken: token } });
        setClients(r.clients);
      } catch {
        // The list is optional; leads still work.
      }
    })();
    void loadCampaigns();
  }, [loadCampaigns]);

  // While a campaign is still sending, refresh its counts every few seconds.
  useEffect(() => {
    if (!campaigns.some((c) => c.status === "sending")) return;
    const t = setInterval(loadCampaigns, 5000);
    return () => clearInterval(t);
  }, [campaigns, loadCampaigns]);

  // The audience changed: the old count no longer applies.
  useEffect(() => setPreview(null), [audience]);

  async function check() {
    if (kind === "leads" && stages.size === 0) {
      toast.error("Pick at least one stage.");
      return;
    }
    setChecking(true);
    try {
      const token = await getAccessToken();
      setPreview(await previewCampaign({ data: { accessToken: token, audience } }));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setChecking(false);
    }
  }

  async function send() {
    const problem = campaignProblem(subject, body);
    if (problem) {
      toast.error(problem);
      return;
    }
    if (!preview) {
      toast.error("Check who it goes to first.");
      return;
    }
    if (!window.confirm(`Send "${subject}" to ${preview.count} people?`)) return;
    setSending(true);
    try {
      const token = await getAccessToken();
      const r = await sendCampaign({ data: { accessToken: token, audience, subject, body } });
      if (!r.ok) toast.error(r.error);
      else {
        toast.success(`Sending to ${r.recipients} people`);
        setSubject("");
        setPreview(null);
        await loadCampaigns();
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  }

  const sampleRecipient = preview?.sample[0] ?? {
    email: "",
    name: "Priya",
    company: "Sunrise Recoveries",
  };

  return (
    <div className="space-y-4 p-4 md:p-6">
      <header>
        <h1 className="text-xl font-semibold tracking-tight">Updates</h1>
        <p className="text-xs text-muted-foreground">
          Email a product update or announcement to clients' admins or to leads. Everyone gets their
          own copy with an unsubscribe link; people who unsubscribed are skipped automatically.
        </p>
      </header>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
        <Card className="lg:col-span-2">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm">
              <Users className="h-4 w-4" /> Who gets it
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <div className="flex w-fit gap-1 rounded-lg border border-border bg-muted/40 p-1">
              {(["clients", "leads"] as AudienceKind[]).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setKind(k)}
                  className={`rounded-md px-3 py-1 font-medium ${
                    kind === k ? "bg-background text-foreground shadow-sm" : "text-muted-foreground"
                  }`}
                >
                  {k === "clients" ? "Clients' admins" : "Leads"}
                </button>
              ))}
            </div>
            {kind === "clients" ? (
              <div className="space-y-1">
                <p className="text-muted-foreground">
                  Leave all unticked to send to every client
                  {clients.length ? ` (${clients.length})` : ""}.
                </p>
                <div className="max-h-64 space-y-1 overflow-y-auto rounded-md border border-border p-2">
                  {clients.length === 0 ? (
                    <p className="text-muted-foreground">No clients linked yet.</p>
                  ) : (
                    clients.map((c) => (
                      <label key={c.clientId} className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={picked.has(c.clientId)}
                          onChange={(e) => {
                            const s = new Set(picked);
                            if (e.target.checked) s.add(c.clientId);
                            else s.delete(c.clientId);
                            setPicked(s);
                          }}
                        />
                        {c.companyName}
                      </label>
                    ))
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-1">
                <p className="text-muted-foreground">Leads (and their contacts) in these stages:</p>
                {SALES_STAGES.map((s) => (
                  <label key={s.key} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={stages.has(s.key)}
                      onChange={(e) => {
                        const n = new Set(stages);
                        if (e.target.checked) n.add(s.key);
                        else n.delete(s.key);
                        setStages(n);
                      }}
                    />
                    {s.label}
                  </label>
                ))}
              </div>
            )}
            <Button size="sm" variant="outline" onClick={check} disabled={checking}>
              {checking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Check who it goes to"}
            </Button>
            {preview && (
              <div className="rounded-md border border-border bg-muted/20 p-2">
                <div className="font-medium">{preview.count} people</div>
                {preview.skippedUnsubscribed > 0 && (
                  <div className="text-muted-foreground">
                    {preview.skippedUnsubscribed} skipped (unsubscribed)
                  </div>
                )}
                <ul className="mt-1 space-y-0.5 text-muted-foreground">
                  {preview.sample.map((r) => (
                    <li key={r.email}>
                      {r.name ? `${r.name} · ` : ""}
                      {r.company ? `${r.company} · ` : ""}
                      {r.email}
                    </li>
                  ))}
                  {preview.count > preview.sample.length && (
                    <li>… and {preview.count - preview.sample.length} more</li>
                  )}
                </ul>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-3">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm">
              <Mail className="h-4 w-4" /> Message
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            <Input
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Subject"
              className="h-8 text-xs"
            />
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={12}
              className="w-full rounded-md border border-input bg-background px-2 py-1 font-mono text-xs"
            />
            <p className="text-muted-foreground">
              Use <code>{"{{name}}"}</code> and <code>{"{{company}}"}</code> to personalise. An
              unsubscribe line is added at the bottom of every email.
            </p>
            <div className="rounded-md border border-border bg-muted/20 p-2">
              <div className="mb-1 text-[10px] uppercase tracking-wider text-muted-foreground">
                Preview
              </div>
              <div className="font-medium">
                {personalise(subject || "(subject)", sampleRecipient)}
              </div>
              <pre className="mt-1 whitespace-pre-wrap font-sans text-foreground/90">
                {personalise(body, sampleRecipient)}
              </pre>
            </div>
            <div className="flex justify-end">
              <Button
                size="sm"
                className="gap-1.5"
                onClick={send}
                disabled={sending || !preview || preview.count === 0}
              >
                {sending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                Send{preview ? ` to ${preview.count}` : ""}
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Sent updates</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <table className="w-full text-xs">
            <thead className="bg-muted/30 text-muted-foreground">
              <tr className="text-left">
                <th className="px-3 py-2 font-medium">When</th>
                <th className="px-3 py-2 font-medium">Subject</th>
                <th className="px-3 py-2 font-medium">To</th>
                <th className="px-3 py-2 font-medium text-right">Sent</th>
                <th className="px-3 py-2 font-medium text-right">Unsubscribed</th>
                <th className="px-3 py-2 font-medium">By</th>
                <th className="px-3 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {campaigns.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-3 py-6 text-center text-muted-foreground">
                    Nothing sent yet.
                  </td>
                </tr>
              ) : (
                campaigns.map((c) => (
                  <tr key={c.id}>
                    <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                      {fmtDateTime(c.created_at)}
                    </td>
                    <td className="px-3 py-2 font-medium">{c.subject}</td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {c.audience.kind === "clients"
                        ? c.audience.clientIds.length
                          ? `${c.audience.clientIds.length} clients' admins`
                          : "All clients' admins"
                        : `Leads: ${c.audience.stages.map(stageLabel).join(", ")}`}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {c.sent_count}/{c.recipients}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{c.unsubscribed_after}</td>
                    <td className="px-3 py-2 text-muted-foreground">{c.created_by_name ?? "—"}</td>
                    <td className="px-3 py-2">
                      <Badge
                        variant="outline"
                        className={
                          c.status === "sent"
                            ? "border-success/40 text-success"
                            : c.status === "failed"
                              ? "border-destructive/40 text-destructive"
                              : ""
                        }
                      >
                        {c.status === "sending"
                          ? "Sending…"
                          : c.status === "sent"
                            ? "Sent"
                            : "Failed"}
                      </Badge>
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
