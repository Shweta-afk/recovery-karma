// The lowest settlement the AI may accept from this borrower (user, 2026-12-24). On the borrower's
// Overview, for the portfolio's manager and admins, while the company has AI calling.
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { getAccessToken } from "@/lib/access-token";
import { errorText } from "@/lib/app-error";
import { formatINR } from "@/lib/mock-debtors";
import { offerAmount, offerProblem } from "@/lib/settlement-offers";
import {
  getSettlementOffer,
  setSettlementOffer,
  type SettlementOffer,
} from "@/lib/settlement-offers.server";
import { useCompanyFeatures } from "@/lib/use-company-features";

export function SettlementOfferBox({ debtorId }: { debtorId: string }) {
  const { aiCalling } = useCompanyFeatures();
  const [offer, setOffer] = useState<SettlementOffer | null>(null);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setOffer(null);
    if (!aiCalling) return;
    let live = true;
    void (async () => {
      try {
        const o = await getSettlementOffer({
          data: { accessToken: await getAccessToken(), debtorId },
        });
        if (!live) return;
        setOffer(o);
        setText(o?.amount ? String(o.amount) : "");
      } catch {
        // Not allowed, or not a saved borrower: the box doesn't show.
      }
    })();
    return () => {
      live = false;
    };
  }, [aiCalling, debtorId]);

  if (!aiCalling || !offer) return null;

  const typed = text.trim() ? offerAmount(text) : null;
  const problem = !text.trim()
    ? null
    : typed === null
      ? "Enter the amount in numbers, such as 12000."
      : offerProblem(typed, offer.due);
  const changed = typed !== null && typed !== offer.amount;

  const save = async (amount: number | null) => {
    setSaving(true);
    try {
      const o = await setSettlementOffer({
        data: { accessToken: await getAccessToken(), debtorId, amount },
      });
      setOffer(o);
      setText(o.amount ? String(o.amount) : "");
      toast.success(amount ? `Settlement amount saved: ${formatINR(amount)}` : "Amount removed");
    } catch (e) {
      toast.error(errorText(e, "Could not save the settlement amount."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Separator />
      <div className="space-y-2">
        <p className="text-[10px] uppercase tracking-wider font-semibold text-muted-foreground">
          Settlement amount for AI calls
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            aria-label="Lowest settlement amount"
            inputMode="decimal"
            className="h-8 w-40"
            placeholder="No amount set"
            value={text}
            disabled={saving}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && changed && !problem && !saving) void save(typed);
            }}
          />
          <Button
            size="sm"
            className="h-8 gap-1"
            disabled={saving || !changed || !!problem}
            onClick={() => void save(typed)}
          >
            {saving && <Loader2 className="h-3 w-3 animate-spin" />}
            Save
          </Button>
          {offer.amount !== null && (
            <Button
              size="sm"
              variant="ghost"
              className="h-8"
              disabled={saving}
              onClick={() => void save(null)}
            >
              Remove
            </Button>
          )}
        </div>
        {problem && <p className="text-xs text-destructive">{problem}</p>}
        <p className="text-xs text-muted-foreground">
          The lowest you will accept
          {offer.due ? ` against ${formatINR(offer.due)} due` : ""}. If the borrower asks to settle,
          the AI asks for their amount first and says yours only if theirs is lower. A manager still
          approves it.
        </p>
        {offer.from === "file" && (
          <p className="text-xs text-muted-foreground">This amount came from the bank file.</p>
        )}
        {offer.from === "samvadx" && offer.setAt && (
          <p className="text-xs text-muted-foreground">
            Set{offer.setBy ? ` by ${offer.setBy}` : ""} on{" "}
            {new Date(offer.setAt).toLocaleDateString("en-IN", {
              day: "numeric",
              month: "short",
              year: "numeric",
              timeZone: "Asia/Kolkata",
            })}
          </p>
        )}
        {!offer.switchOn && (
          <p className="text-xs text-destructive">
            Not used yet: your admin has switched off settlement amounts in AI Calling.
          </p>
        )}
      </div>
    </>
  );
}
