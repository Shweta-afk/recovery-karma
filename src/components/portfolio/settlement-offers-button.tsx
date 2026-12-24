// Settlement amounts for many borrowers at once (user, 2026-12-24): download the list, fill in the
// Settlement Offer column, upload it. Checked first, saved only on the second click.
import { useRef, useState } from "react";
import { Download, HandCoins, Loader2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { getAccessToken } from "@/lib/access-token";
import { errorText } from "@/lib/app-error";
import { readSheet } from "@/lib/read-sheet";
import { readOffers, type OfferRow } from "@/lib/settlement-offers";
import {
  getOfferSheet,
  uploadSettlementOffers,
  type OfferUploadResult,
} from "@/lib/settlement-offers.server";
import { useCompanyFeatures } from "@/lib/use-company-features";
import { downloadXlsx } from "@/lib/xlsx-export";

interface Checked {
  fileName: string;
  rows: OfferRow[];
  blank: number;
  unreadable: string[];
  result: OfferUploadResult;
}

export function SettlementOffersButton({
  portfolioId,
  portfolioName,
}: {
  portfolioId: string;
  portfolioName: string;
}) {
  const { aiCalling } = useCompanyFeatures();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<"list" | "check" | "save" | null>(null);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  if (!aiCalling) return null;

  const send = async (rows: OfferRow[], check: boolean) =>
    uploadSettlementOffers({
      data: { accessToken: await getAccessToken(), portfolioId, check, rows },
    });

  const download = async () => {
    setBusy("list");
    setProblem(null);
    try {
      const rows = await getOfferSheet({
        data: { accessToken: await getAccessToken(), portfolioId },
      });
      await downloadXlsx(`Settlement offers - ${portfolioName}`, [
        {
          name: "Settlement offers",
          headers: ["Loan ID", "Name", "Amount due", "Settlement Offer"],
          rows: rows.map((r) => [r.loan, r.name, r.due, r.amount]),
        },
      ]);
    } catch (e) {
      setProblem(errorText(e, "Could not download the list."));
    } finally {
      setBusy(null);
    }
  };

  const choose = async (file: File) => {
    setBusy("check");
    setProblem(null);
    setChecked(null);
    try {
      const read = readOffers(await readSheet(file));
      if (read.error) throw new Error(read.error);
      if (!read.rows.length)
        throw new Error("No settlement amounts found. Fill in the Settlement Offer column.");
      setChecked({ fileName: file.name, ...read, result: await send(read.rows, true) });
    } catch (e) {
      setProblem(errorText(e, "Could not read this file."));
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    if (!checked) return;
    setBusy("save");
    try {
      const { saved } = await send(checked.rows, false);
      toast.success(`Settlement amounts saved for ${saved} borrowers`);
      setOpen(false);
    } catch (e) {
      setProblem(errorText(e, "Could not save the amounts."));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        className="h-7 gap-1 text-xs"
        onClick={() => {
          setChecked(null);
          setProblem(null);
          setOpen(true);
        }}
        title="The lowest settlement the AI may accept, for many borrowers at once"
      >
        <HandCoins className="h-3 w-3" />
        Settlement offers
      </Button>
      <Dialog open={open} onOpenChange={(o) => busy !== "save" && setOpen(o)}>
        <DialogContent className="max-w-lg">
          <DialogHeader className="pr-6">
            <DialogTitle className="break-words leading-snug">
              Settlement offers · {portfolioName}
            </DialogTitle>
            <DialogDescription>
              The lowest amount you will accept from each borrower. The AI says it only when they
              ask to settle and offer less. A manager still approves every settlement.
            </DialogDescription>
          </DialogHeader>
          <ol className="list-decimal space-y-1 pl-5 text-sm">
            <li>Download the list of borrowers.</li>
            <li>Fill in the Settlement Offer column. Leave it blank for no change.</li>
            <li>Upload the file here.</li>
          </ol>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              className="gap-1"
              disabled={!!busy}
              onClick={() => void download()}
            >
              {busy === "list" ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Download className="h-3 w-3" />
              )}
              Download list
            </Button>
            <Button
              size="sm"
              variant={checked ? "outline" : "default"}
              className="gap-1"
              disabled={!!busy}
              onClick={() => input.current?.click()}
            >
              {busy === "check" ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Upload className="h-3 w-3" />
              )}
              {checked ? "Choose another file" : "Upload file"}
            </Button>
            <input
              ref={input}
              type="file"
              accept=".xlsx,.csv"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                // So choosing the same, corrected file again is noticed.
                e.target.value = "";
                if (f) void choose(f);
              }}
            />
          </div>
          {problem && <p className="text-sm text-destructive">{problem}</p>}
          {checked && (
            <div className="space-y-3 rounded-md border border-border p-3 text-sm">
              <p className="break-all text-xs text-muted-foreground">{checked.fileName}</p>
              <p className="font-medium">
                {checked.result.saved
                  ? `${checked.result.saved} borrowers will get a settlement amount.`
                  : "No borrower in this file can be saved."}
              </p>
              <div className="space-y-1 text-xs">
                <Skipped what="not less than the amount due" loans={checked.result.tooHigh} />
                <Skipped
                  what="not an open account in this portfolio"
                  loans={checked.result.notFound}
                />
                <Skipped
                  what="listed twice with different amounts"
                  loans={checked.result.conflicting}
                />
                <Skipped what="amount or Loan ID could not be read" loans={checked.unreadable} />
                {checked.blank > 0 && (
                  <p className="text-muted-foreground">{checked.blank} left blank: no change.</p>
                )}
              </div>
              {checked.result.saved > 0 && (
                <Button size="sm" className="gap-1" disabled={!!busy} onClick={() => void save()}>
                  {busy === "save" && <Loader2 className="h-3 w-3 animate-spin" />}
                  Save {checked.result.saved} amounts
                </Button>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function Skipped({ what, loans }: { what: string; loans: string[] }) {
  if (!loans.length) return null;
  return (
    <p className="break-words text-destructive">
      {loans.length} skipped, {what}: {loans.slice(0, 5).join(", ")}
      {loans.length > 5 ? ` and ${loans.length - 5} more` : ""}
    </p>
  );
}
