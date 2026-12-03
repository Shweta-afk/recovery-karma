// Superadmin → company → Calling: the agreement listing the numbers, lines and extensions SamvadX
// gave this company. Shared with the company's admin, who signs it on Billing & Agreements.
import { useCallback, useEffect, useState } from "react";
import { Eye, FileSignature, Loader2, Mail } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ContractViewerDialog, ViewContractButton } from "@/components/contracts/contract-body";
import { getAccessToken } from "@/lib/access-token";
import { errorText } from "@/lib/app-error";
import { whenLabel } from "@/lib/billing-delivery";
import {
  createServiceAllocation,
  getServiceAllocation,
  sendContractDocument,
} from "@/lib/contracts.server";
import { ALLOCATION_TITLE } from "@/lib/service-allocation";

type View = Awaited<ReturnType<typeof getServiceAllocation>>;

function stage(latest: NonNullable<View["latest"]>): string {
  const s = latest.status;
  if (s?.signedAt) return `Signed by ${s.signedName} on ${whenLabel(s.signedAt)}`;
  if (s?.viewedAt) return `Opened ${whenLabel(s.viewedAt)}, not signed yet`;
  if (s?.sentAt) return `Emailed ${whenLabel(s.sentAt)}, not opened yet`;
  return "Not opened yet";
}

export function ServiceAllocationCard({ clientId }: { clientId: string }) {
  const [view, setView] = useState<View | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const v = await getServiceAllocation({
        data: { accessToken: await getAccessToken(), clientId },
      });
      setView(v);
      setTo((cur) => cur || v.billingEmail || "");
    } catch (e) {
      toast.error(errorText(e, "Could not load the calling services schedule"));
    }
  }, [clientId]);
  useEffect(() => {
    void load();
  }, [load]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
      await load();
    } catch (e) {
      toast.error(errorText(e, "That didn't work"));
    } finally {
      setBusy(false);
    }
  };

  const share = () =>
    run(async () => {
      await createServiceAllocation({ data: { accessToken: await getAccessToken(), clientId } });
      toast.success("Shared — the company's admin can read and sign it now");
    });

  const email = (documentId: string) =>
    run(async () => {
      const r = await sendContractDocument({
        data: { accessToken: await getAccessToken(), documentId, clientId, to: to.trim() },
      });
      if (r.mailto) {
        window.location.href = r.mailto;
        toast.success("Your mail app is opening with the email written — press Send there");
      } else toast.success(`Sent to ${to.trim()}`);
    });

  const latest = view?.latest ?? null;
  const nothing = !!view && !view.numbers && !view.lines && !view.extensions;

  return (
    <Card>
      <CardHeader className="border-b border-border pb-3">
        <CardTitle className="flex items-center gap-2 text-sm font-semibold">
          <FileSignature className="h-4 w-4 text-primary" />
          Agreement for numbers, lines and extensions
        </CardTitle>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Lists everything given to this company for calling. Their admin signs it on Billing &
          Agreements.
        </p>
      </CardHeader>
      <CardContent className="space-y-3 pt-4 text-xs">
        {!view ? (
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        ) : (
          <>
            <p>
              Given now: <strong>{view.numbers}</strong> numbers, <strong>{view.lines}</strong>{" "}
              lines, <strong>{view.extensions}</strong> extensions.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                className="h-8 gap-1 text-xs"
                onClick={() => setPreviewing(true)}
              >
                <Eye className="h-3.5 w-3.5" /> Preview
              </Button>
              <Button
                size="sm"
                className="h-8 text-xs"
                disabled={busy || nothing || (!!latest && !latest.outOfDate)}
                onClick={share}
              >
                {latest ? "Share updated agreement" : "Share with company"}
              </Button>
            </div>
            {latest && (
              <div className="space-y-2 rounded-lg border border-border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    Shared {whenLabel(latest.createdAt)} · {stage(latest)}
                  </span>
                  <ViewContractButton documentId={latest.id} title={ALLOCATION_TITLE} />
                </div>
                {latest.outOfDate ? (
                  <p className="text-amber-700 dark:text-amber-400">
                    Their numbers, lines or extensions have changed since. Share an updated
                    agreement.
                  </p>
                ) : (
                  !latest.status?.signedAt && (
                    <div className="flex flex-wrap gap-2">
                      <Input
                        type="email"
                        value={to}
                        onChange={(e) => setTo(e.target.value)}
                        placeholder="Company's email"
                        aria-label="Email the agreement to"
                        className="h-8 w-64 text-xs"
                      />
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 gap-1 text-xs"
                        disabled={busy || !to.trim()}
                        onClick={() => email(latest.id)}
                      >
                        <Mail className="h-3.5 w-3.5" /> Email it
                      </Button>
                    </div>
                  )
                )}
              </div>
            )}
          </>
        )}
      </CardContent>
      <ContractViewerDialog
        title={`${ALLOCATION_TITLE} — preview`}
        body={previewing ? (view?.preview ?? null) : null}
        onClose={() => setPreviewing(false)}
      />
    </Card>
  );
}
