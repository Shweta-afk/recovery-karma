// AI calls for one portfolio (user, 2026-12-23): on or off, and the lender name the AI says. The same
// two fields are on the upload page (step 4) and behind a button on the portfolio's header.
// Shown only while SamvadX has AI calling on for the company; server: ai-settings-actions.server.ts.
import { useEffect, useState } from "react";
import { Bot, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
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
import { errorText } from "@/lib/app-error";
import { lenderNameProblem } from "@/lib/ai-agent/settings";
import { getAiPortfolio, setAiPortfolio } from "@/lib/ai-settings-actions.server";
import { useCompanyFeatures } from "@/lib/use-company-features";

export interface AiChoice {
  on: boolean;
  lenderName: string;
}
export const NO_AI: AiChoice = { on: false, lenderName: "" };

export async function saveAiPortfolio(portfolioId: string, v: AiChoice) {
  return setAiPortfolio({
    data: {
      accessToken: await getAccessToken(),
      portfolioId,
      on: v.on,
      bankName: v.lenderName.trim(),
    },
  });
}

export function AiPortfolioFields({
  value,
  onChange,
  disabled,
}: {
  value: AiChoice;
  onChange: (v: AiChoice) => void;
  disabled?: boolean;
}) {
  const name = value.lenderName.trim() || "the lender";
  return (
    <div className="space-y-3">
      <label className="flex items-start justify-between gap-4">
        <span>
          <span className="block text-sm font-medium">Use AI calls on this portfolio</span>
          <span className="block text-xs text-muted-foreground">
            Nobody is called until you start the AI from Call Queue, AI Queue.
          </span>
        </span>
        <Switch
          checked={value.on}
          disabled={disabled}
          onCheckedChange={(on) => onChange({ ...value, on })}
        />
      </label>
      {value.on && (
        <label className="block space-y-1">
          <span className="block text-sm font-medium">Lender name the AI says</span>
          <Input
            value={value.lenderName}
            maxLength={60}
            disabled={disabled}
            placeholder="The lender the borrower took the loan from"
            onChange={(e) => onChange({ ...value, lenderName: e.target.value })}
          />
          <span className="block text-xs text-muted-foreground">
            The borrower hears: calling on behalf of {name}.
          </span>
        </label>
      )}
    </div>
  );
}

export function AiPortfolioButton({
  portfolioId,
  portfolioName,
}: {
  portfolioId: string;
  portfolioName: string;
}) {
  const { aiCalling } = useCompanyFeatures();
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<(AiChoice & { waiting: number }) | null>(null);
  const [value, setValue] = useState<AiChoice>(NO_AI);
  const [failed, setFailed] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!aiCalling) return;
    let live = true;
    void (async () => {
      try {
        const v = await getAiPortfolio({
          data: { accessToken: await getAccessToken(), portfolioId },
        });
        if (!live) return;
        setSaved(v);
        setValue({ on: v.on, lenderName: v.lenderName });
        setFailed(null);
      } catch (e) {
        if (live) setFailed(errorText(e, "Could not load this portfolio's AI setting."));
      }
    })();
    return () => {
      live = false;
    };
    // Read again on opening: the admin may have changed it meanwhile.
  }, [aiCalling, portfolioId, open]);

  if (!aiCalling) return null;

  const save = async () => {
    const problem = value.on ? lenderNameProblem(value.lenderName) : null;
    if (problem) {
      toast.error(problem);
      return;
    }
    if (
      !value.on &&
      saved?.waiting &&
      !window.confirm(`${saved.waiting} accounts are waiting for the AI. Take them off its list?`)
    )
      return;
    setSaving(true);
    try {
      await saveAiPortfolio(portfolioId, value);
      toast.success(
        value.on
          ? `AI calls on for ${portfolioName}. It says it is calling on behalf of ${value.lenderName.trim()}.`
          : `AI calls off for ${portfolioName}`,
      );
      setOpen(false);
    } catch (e) {
      toast.error(errorText(e, "Could not save."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        className="h-7 gap-1 text-xs"
        onClick={() => setOpen(true)}
        title="Whether the AI may call this portfolio, and the lender name it says"
      >
        <Bot className="h-3 w-3" />
        AI calls{saved ? (saved.on ? ": on" : ": off") : ""}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader className="pr-6">
            <DialogTitle className="break-words leading-snug">
              AI calls · {portfolioName}
            </DialogTitle>
            <DialogDescription>
              The lender name is said to every borrower the AI calls here.
            </DialogDescription>
          </DialogHeader>
          {failed ? (
            <p className="text-sm text-destructive">{failed}</p>
          ) : !saved ? (
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          ) : (
            <>
              <AiPortfolioFields value={value} onChange={setValue} disabled={saving} />
              <div className="flex justify-end">
                <Button
                  size="sm"
                  className="gap-1"
                  disabled={
                    saving ||
                    (value.on === saved.on && value.lenderName.trim() === saved.lenderName)
                  }
                  onClick={() => void save()}
                >
                  {saving && <Loader2 className="h-3 w-3 animate-spin" />}
                  Save
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
