// Share Details, Settlement and Create Follow-up on a borrower. All three used to be buttons that
// only showed a message (until 2026-12-04).
import { useEffect, useState } from "react";
import { BellPlus, Copy, HandCoins, Loader2, Mail, Share2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAuth } from "@/lib/auth";
import { errorText } from "@/lib/app-error";
import { getAccessToken } from "@/lib/access-token";
import { requestSettlement } from "@/lib/case-actions.server";
import { commitmentDateProblem } from "@/lib/commitment-date";
import { todayIstKey } from "@/lib/date-filter";
import { formatINR } from "@/lib/mock-debtors";
import { getSettlements, refreshSettlements } from "@/lib/payments-store";
import { FOLLOW_UP, saveReminder } from "@/lib/reminder-store";

interface Person {
  id: string;
  name: string;
  phone: string;
}

const BTN = "gap-1.5 h-8 active:scale-95";

/** A reminder that pops up for whoever sets it, on the day and time they pick. */
export function FollowUpButton({ d, className = BTN }: { d: Person; className?: string }) {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  // Reminders pop up in the agent's and manager's app only.
  if (!user || (user.role !== "agent" && user.role !== "manager")) return null;

  const save = async () => {
    const problem = date ? commitmentDateProblem(date) : "Pick a date";
    if (problem) return toast.error(problem);
    setBusy(true);
    try {
      await saveReminder({
        id: crypto.randomUUID(),
        agentId: user.email,
        debtorId: d.id,
        debtorName: d.name,
        phone: d.phone,
        kind: "callback",
        dueDate: date,
        dueTime: time || undefined,
        message: `${FOLLOW_UP}${note.trim()}`,
        createdAt: new Date().toISOString(),
      });
      toast.success(`Follow-up set for ${date}${time ? ` at ${time}` : ""}`, {
        description: `You will be reminded about ${d.name}.`,
      });
      setOpen(false);
      setDate("");
      setTime("");
      setNote("");
    } catch (e) {
      toast.error(errorText(e, "The follow-up was not saved"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button size="sm" variant="outline" className={className} onClick={() => setOpen(true)}>
        <BellPlus className="h-3.5 w-3.5" />
        Create Follow-up
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Create follow-up</DialogTitle>
            <DialogDescription>
              You will get a reminder about {d.name} at the time you pick.
            </DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="fu-date">Date</Label>
              <Input
                id="fu-date"
                type="date"
                min={todayIstKey()}
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="fu-time">Time (optional)</Label>
              <Input
                id="fu-time"
                type="time"
                value={time}
                onChange={(e) => setTime(e.target.value)}
              />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="fu-note">Note (optional)</Label>
            <Textarea
              id="fu-note"
              rows={2}
              maxLength={300}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="What to do or ask"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" onClick={save} disabled={busy}>
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Set reminder
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Proposes a settlement to the manager, who approves or rejects it in Payments → Settlements. */
export function SettlementButton({ d }: { d: Person & { loanAmount: number } }) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [waiting, setWaiting] = useState(() => pendingFor(d.id));

  useEffect(() => {
    if (!open) return;
    const load = () => setWaiting(pendingFor(d.id));
    window.addEventListener("settlements-updated", load);
    refreshSettlements()
      .then(load)
      .catch(() => {});
    return () => window.removeEventListener("settlements-updated", load);
  }, [open, d.id]);

  const value = parseFloat(amount.replace(/,/g, ""));
  const waiver = value > 0 && d.loanAmount > 0 ? Math.round((1 - value / d.loanAmount) * 100) : 0;

  const send = async () => {
    if (!(value > 0)) return toast.error("Enter the settlement amount");
    if (d.loanAmount > 0 && value > d.loanAmount)
      return toast.error(`The settlement can't be more than the ${formatINR(d.loanAmount)} owed`);
    const problem = commitmentDateProblem(date);
    if (problem) return toast.error(problem);
    setBusy(true);
    try {
      await requestSettlement({
        data: {
          accessToken: await getAccessToken(),
          id: requestId,
          debtorId: d.id,
          amount: value,
          payBy: date || undefined,
          notes: notes.trim() || undefined,
        },
      });
      toast.success("Settlement sent for approval");
      setRequestId(crypto.randomUUID());
      setOpen(false);
      setAmount("");
      setDate("");
      setNotes("");
      refreshSettlements().catch(() => {});
    } catch (e) {
      toast.error(errorText(e, "The settlement was not sent"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button size="sm" variant="outline" className={BTN} onClick={() => setOpen(true)}>
        <HandCoins className="h-3.5 w-3.5" />
        Settlement
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Propose a settlement</DialogTitle>
            <DialogDescription>
              {d.name} owes {formatINR(d.loanAmount)}. The manager approves or rejects this, and you
              are told.
            </DialogDescription>
          </DialogHeader>
          {waiting && (
            <p className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs">
              A settlement of {formatINR(waiting.proposedAmount)} is already waiting for approval.
            </p>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="st-amount">Settlement amount (₹)</Label>
              <Input
                id="st-amount"
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
              {waiver > 0 && <p className="text-xs text-muted-foreground">{waiver}% waiver</p>}
            </div>
            <div className="space-y-1">
              <Label htmlFor="st-date">To be paid by (optional)</Label>
              <Input
                id="st-date"
                type="date"
                min={todayIstKey()}
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="st-notes">Why (optional)</Label>
            <Textarea
              id="st-notes"
              rows={2}
              maxLength={900}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" onClick={send} disabled={busy}>
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Send for approval
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function pendingFor(debtorId: string) {
  return getSettlements().find((s) => s.debtorId === debtorId && s.status === "pending_manager");
}

/** The loan's details as text to copy or email. SamvadX itself sends nothing. */
export function ShareDetailsButton({
  d,
  loanId,
}: {
  d: Person & { email?: string; loanAmount: number };
  loanId: string;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");

  const start = () => {
    setText(
      [
        `Dear ${d.name},`,
        "",
        `Loan ID: ${loanId}`,
        `Amount due: ${formatINR(d.loanAmount)}`,
        "",
        "Please pay using your lender's official payment options.",
      ].join("\n"),
    );
    setOpen(true);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Copied — paste it where you want to send it");
    } catch {
      toast.error("Could not copy — select the text and copy it yourself");
    }
  };

  return (
    <>
      <Button size="sm" variant="outline" className={BTN} onClick={start}>
        <Share2 className="h-3.5 w-3.5" />
        Share Details
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Share details with {d.name}</DialogTitle>
            <DialogDescription>
              Add the bank's payment link or account if you have it, then copy the message or open
              it in your email.
            </DialogDescription>
          </DialogHeader>
          <Textarea
            aria-label="Message"
            rows={8}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <DialogFooter>
            <Button variant="outline" size="sm" asChild>
              <a
                href={`mailto:${encodeURIComponent(d.email ?? "")}?subject=${encodeURIComponent(`Your loan ${loanId}`)}&body=${encodeURIComponent(text)}`}
              >
                <Mail className="h-3.5 w-3.5" />
                Open in email
              </a>
            </Button>
            <Button size="sm" onClick={copy}>
              <Copy className="h-3.5 w-3.5" />
              Copy
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
