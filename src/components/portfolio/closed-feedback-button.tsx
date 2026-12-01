// Portfolio Overview header: the banker's feedback file for a CLOSED portfolio (user, 2026-11-29 —
// the Feedback File page lists open portfolios only). Same form and server checks as that page.
import { useState } from "react";
import { FileSpreadsheet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FeedbackFileForm } from "@/components/audit/feedback-file-form";

export function ClosedFeedbackButton({
  portfolioId,
  portfolioName,
}: {
  portfolioId: string;
  portfolioName: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        className="h-7 gap-1 text-xs"
        onClick={() => setOpen(true)}
        title="Download the bank's feedback file for this closed portfolio"
      >
        <FileSpreadsheet className="h-3 w-3" />
        Download feedback file
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-sm">Feedback file · {portfolioName}</DialogTitle>
          </DialogHeader>
          {open && <FeedbackFileForm fixedPortfolioId={portfolioId} />}
        </DialogContent>
      </Dialog>
    </>
  );
}
