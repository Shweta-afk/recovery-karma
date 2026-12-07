// Demos for one lead, on the lead detail page (2026-11-28): book a demo, mark it done with the
// presenter's write-up and send feedback links, see what attendees answered.

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { CalendarPlus, ExternalLink, Loader2, Send, Star, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { getAccessToken } from "@/lib/access-token";
import {
  createDemo,
  listLeadDemos,
  markDemoDone,
  resendFeedback,
  setDemoStatus,
  type DemoFeedbackRow,
  type SalesDemoRow,
} from "@/lib/sales-demos.server";
import type { SalesContactRow, SalesLeadRow, SalesPerson } from "@/lib/sales.server";
import {
  INTEREST_LEVELS,
  NEXT_STEPS,
  demoStatusLabel,
  summariseFeedback,
  type Attendee,
} from "@/lib/sales/demo-rules";
import { fmtDateTime, personName } from "@/lib/sales/sales-store";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function LeadDemosCard({
  lead,
  contacts,
  people,
  onChanged,
}: {
  lead: SalesLeadRow;
  contacts: SalesContactRow[];
  people: SalesPerson[];
  onChanged: () => Promise<void>;
}) {
  const [demos, setDemos] = useState<SalesDemoRow[]>([]);
  const [feedback, setFeedback] = useState<Record<string, DemoFeedbackRow[]>>({});
  const [canEdit, setCanEdit] = useState(false);
  const [loading, setLoading] = useState(true);
  const [booking, setBooking] = useState(false);
  const [closing, setClosing] = useState<SalesDemoRow | null>(null);

  const reload = useCallback(async () => {
    try {
      const token = await getAccessToken();
      const r = await listLeadDemos({ data: { accessToken: token, leadId: lead.id } });
      setDemos(r.demos);
      setFeedback(r.feedback);
      setCanEdit(r.canEdit);
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setLoading(false);
    }
  }, [lead.id]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const refreshAll = async () => {
    await reload();
    await onChanged();
  };

  async function changeStatus(d: SalesDemoRow, status: "no_show" | "cancelled" | "scheduled") {
    try {
      const token = await getAccessToken();
      await setDemoStatus({ data: { accessToken: token, id: d.id, status } });
      await refreshAll();
    } catch (e) {
      toast.error(errText(e));
    }
  }

  async function remind(d: SalesDemoRow, f: DemoFeedbackRow) {
    try {
      const token = await getAccessToken();
      const r = await resendFeedback({
        data: { accessToken: token, demoId: d.id, feedbackId: f.id },
      });
      if (r.ok) toast.success(`Link sent again to ${f.attendee_email}`);
      else toast.error("Email isn't set up, or the provider refused it.");
      await reload();
    } catch (e) {
      toast.error(errText(e));
    }
  }

  // Suggested attendees for a new demo: the lead's own contact + the people at the company.
  const suggested: Attendee[] = [
    ...(lead.email ? [{ name: lead.contact_name ?? "", email: lead.email }] : []),
    ...contacts.filter((c) => c.email).map((c) => ({ name: c.name, email: c.email! })),
  ];

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm">Demos</CardTitle>
        {canEdit && (
          <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setBooking(true)}>
            <CalendarPlus className="h-3.5 w-3.5" /> Book a demo
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-3 text-xs">
        {loading ? (
          <div className="text-muted-foreground">
            <Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" /> Loading…
          </div>
        ) : demos.length === 0 ? (
          <p className="text-muted-foreground">No demo booked yet.</p>
        ) : (
          demos.map((d) => {
            const fb = feedback[d.id] ?? [];
            const sum = summariseFeedback(fb);
            return (
              <div key={d.id} className="space-y-2 rounded-md border border-border bg-muted/20 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-medium text-foreground">{fmtDateTime(d.scheduled_at)}</div>
                    <div className="text-muted-foreground">
                      {d.duration_minutes} min · presenter {personName(people, d.presenter_id)}
                      {d.location ? ` · ${d.location}` : ""}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge
                      variant="outline"
                      className={
                        d.status === "done"
                          ? "border-success/40 text-success"
                          : d.status === "scheduled"
                            ? ""
                            : "text-muted-foreground"
                      }
                    >
                      {demoStatusLabel(d.status)}
                    </Badge>
                    {d.meeting_link && (
                      <a
                        href={d.meeting_link}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="inline-flex items-center gap-1 text-primary hover:underline"
                      >
                        Join <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                </div>

                {d.attendees.length > 0 && (
                  <div className="text-muted-foreground">
                    Attendees: {d.attendees.map((a) => a.name || a.email).join(", ")}
                  </div>
                )}

                {d.status === "done" && (d.interest_level || d.next_step || d.objections) && (
                  <div className="rounded border border-border bg-background p-2">
                    <div>
                      {d.interest_level &&
                        `Interest: ${INTEREST_LEVELS.find((i) => i.key === d.interest_level)?.label}`}
                      {d.interest_level && d.next_step && " · "}
                      {d.next_step &&
                        `Next: ${NEXT_STEPS.find((n) => n.key === d.next_step)?.label}`}
                    </div>
                    {d.objections && (
                      <div className="mt-1 text-muted-foreground">Objections: {d.objections}</div>
                    )}
                  </div>
                )}

                {fb.length > 0 && (
                  <div className="space-y-1 rounded border border-border bg-background p-2">
                    <div className="flex items-center justify-between">
                      <span className="font-medium">
                        Feedback: {sum.responded} of {fb.length} answered
                      </span>
                      {sum.avgOverall != null && (
                        <span className="inline-flex items-center gap-1">
                          <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
                          {sum.avgOverall.toFixed(1)}/5
                          {sum.avgBuy != null && ` · buy ${sum.avgBuy.toFixed(1)}/10`}
                        </span>
                      )}
                    </div>
                    {fb.map((f) => (
                      <div key={f.id} className="border-t border-border pt-1">
                        <div className="flex items-center justify-between gap-2">
                          <span>{f.attendee_name || f.attendee_email}</span>
                          {f.submitted_at ? (
                            <span className="text-success">
                              {f.overall_rating}/5
                              {f.buy_likelihood != null && ` · buy ${f.buy_likelihood}/10`}
                            </span>
                          ) : canEdit ? (
                            <button
                              type="button"
                              onClick={() => remind(d, f)}
                              className="inline-flex items-center gap-1 text-primary hover:underline"
                            >
                              <Send className="h-3 w-3" /> {f.sent_at ? "Remind" : "Send link"}
                            </button>
                          ) : (
                            <span className="text-muted-foreground">waiting</span>
                          )}
                        </div>
                        {f.submitted_at &&
                          (f.concerns || f.comment || f.features_of_interest?.length) && (
                            <div className="text-muted-foreground">
                              {f.features_of_interest?.length
                                ? `Liked: ${f.features_of_interest.join(", ")}. `
                                : ""}
                              {f.concerns ? `Concerns: ${f.concerns}. ` : ""}
                              {f.comment ?? ""}
                            </div>
                          )}
                      </div>
                    ))}
                  </div>
                )}

                {canEdit && d.status === "scheduled" && (
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" onClick={() => setClosing(d)}>
                      Mark done
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => changeStatus(d, "no_show")}>
                      No-show
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => changeStatus(d, "cancelled")}
                    >
                      Cancel
                    </Button>
                  </div>
                )}
                {canEdit && (d.status === "no_show" || d.status === "cancelled") && (
                  <Button size="sm" variant="outline" onClick={() => changeStatus(d, "scheduled")}>
                    Back to scheduled
                  </Button>
                )}
              </div>
            );
          })
        )}
      </CardContent>

      <BookDemoDialog
        open={booking}
        onClose={() => setBooking(false)}
        lead={lead}
        people={people}
        suggested={suggested}
        onSaved={refreshAll}
      />
      <DoneDialog demo={closing} onClose={() => setClosing(null)} onSaved={refreshAll} />
    </Card>
  );
}

function localInputValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function BookDemoDialog({
  open,
  onClose,
  lead,
  people,
  suggested,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  lead: SalesLeadRow;
  people: SalesPerson[];
  suggested: Attendee[];
  onSaved: () => Promise<void>;
}) {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(11, 0, 0, 0);
  const [when, setWhen] = useState(localInputValue(tomorrow));
  const [duration, setDuration] = useState("30");
  const [link, setLink] = useState("");
  const [location, setLocation] = useState("");
  const [presenter, setPresenter] = useState<string>(lead.owner_id ?? "none");
  const [attendees, setAttendees] = useState<Attendee[]>([]);
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) setAttendees(suggested);
    // Only when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function addAttendee() {
    const email = newEmail.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      toast.error("Enter a valid email.");
      return;
    }
    if (attendees.some((a) => a.email.toLowerCase() === email.toLowerCase())) return;
    setAttendees([...attendees, { name: newName.trim(), email }]);
    setNewName("");
    setNewEmail("");
  }

  async function save() {
    const t = new Date(when);
    if (Number.isNaN(t.getTime())) {
      toast.error("Pick a date and time.");
      return;
    }
    setBusy(true);
    try {
      const token = await getAccessToken();
      await createDemo({
        data: {
          accessToken: token,
          leadId: lead.id,
          scheduledAt: t.toISOString(),
          durationMinutes: Number(duration) || 30,
          meetingLink: link.trim() || null,
          location: location.trim() || null,
          presenterId: presenter === "none" ? null : presenter,
          attendees,
        },
      });
      toast.success("Demo booked");
      await onSaved();
      onClose();
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Book a demo — {lead.company_name}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <span className="mb-1 block text-xs text-muted-foreground">Date and time</span>
              <Input
                type="datetime-local"
                value={when}
                onChange={(e) => setWhen(e.target.value)}
                className="h-8 text-xs"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-muted-foreground">Length</span>
              <Select value={duration} onValueChange={setDuration}>
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {["15", "30", "45", "60", "90"].map((m) => (
                    <SelectItem key={m} value={m} className="text-xs">
                      {m} minutes
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
            <label className="col-span-2 block">
              <span className="mb-1 block text-xs text-muted-foreground">
                Meeting link (Google Meet, Zoom, Teams…)
              </span>
              <Input
                value={link}
                onChange={(e) => setLink(e.target.value)}
                placeholder="https://"
                className="h-8 text-xs"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-muted-foreground">Or in person at</span>
              <Input
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                className="h-8 text-xs"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-muted-foreground">Presenter</span>
              <Select value={presenter} onValueChange={setPresenter}>
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none" className="text-xs">
                    Me / not set
                  </SelectItem>
                  {people
                    .filter((p) => p.is_active)
                    .map((p) => (
                      <SelectItem key={p.id} value={p.id} className="text-xs">
                        {p.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </label>
          </div>
          <div>
            <div className="mb-1 text-xs text-muted-foreground">
              Attendees (they get the feedback link afterwards)
            </div>
            <div className="space-y-1">
              {attendees.map((a) => (
                <div
                  key={a.email}
                  className="flex items-center justify-between rounded border border-border px-2 py-1 text-xs"
                >
                  <span>
                    {a.name ? `${a.name} · ` : ""}
                    {a.email}
                  </span>
                  <button
                    type="button"
                    onClick={() => setAttendees(attendees.filter((x) => x.email !== a.email))}
                    className="text-muted-foreground hover:text-destructive"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
            <div className="mt-2 flex gap-2">
              <Input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Name"
                className="h-8 text-xs"
              />
              <Input
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder="Email"
                className="h-8 text-xs"
              />
              <Button size="sm" variant="outline" onClick={addAttendee}>
                Add
              </Button>
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={busy}>
            {busy && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}Book
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DoneDialog({
  demo,
  onClose,
  onSaved,
}: {
  demo: SalesDemoRow | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [interest, setInterest] = useState<string>("warm");
  const [next, setNext] = useState<string>("proposal");
  const [objections, setObjections] = useState("");
  const [notes, setNotes] = useState("");
  const [ask, setAsk] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (demo) setAsk(new Set(demo.attendees.map((a) => a.email)));
  }, [demo]);

  if (!demo) return null;

  async function save() {
    if (!demo) return;
    setBusy(true);
    try {
      const token = await getAccessToken();
      const r = await markDemoDone({
        data: {
          accessToken: token,
          id: demo.id,
          interestLevel: interest as "hot" | "warm" | "cold" | "none",
          nextStep: next as "trial" | "proposal" | "another_demo" | "not_now" | "signed",
          objections: objections.trim() || null,
          notes: notes.trim() || null,
          askFeedbackFrom: [...ask],
        },
      });
      if (r.asked > 0 && r.sent < r.asked) {
        toast.warning(
          `Demo saved. ${r.sent} of ${r.asked} feedback emails went out — use "Send link" for the rest.`,
        );
      } else {
        toast.success(r.asked ? `Demo saved — feedback link sent to ${r.sent}` : "Demo saved");
      }
      await onSaved();
      onClose();
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={!!demo} onOpenChange={(v) => !v && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>How did the demo go?</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <span className="mb-1 block text-xs text-muted-foreground">Their interest</span>
              <Select value={interest} onValueChange={setInterest}>
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {INTEREST_LEVELS.map((i) => (
                    <SelectItem key={i.key} value={i.key} className="text-xs">
                      {i.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-muted-foreground">Next step</span>
              <Select value={next} onValueChange={setNext}>
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {NEXT_STEPS.map((n) => (
                    <SelectItem key={n.key} value={n.key} className="text-xs">
                      {n.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
          </div>
          <label className="block">
            <span className="mb-1 block text-xs text-muted-foreground">Objections they raised</span>
            <textarea
              value={objections}
              onChange={(e) => setObjections(e.target.value)}
              rows={2}
              className="w-full rounded-md border border-input bg-background px-2 py-1 text-sm"
              placeholder="Price, integration with their LMS, timing…"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-muted-foreground">Your notes</span>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              className="w-full rounded-md border border-input bg-background px-2 py-1 text-sm"
            />
          </label>
          <div>
            <div className="mb-1 text-xs text-muted-foreground">Email the feedback form to</div>
            {demo.attendees.length === 0 ? (
              <p className="text-xs text-muted-foreground">No attendees were added to this demo.</p>
            ) : (
              demo.attendees.map((a) => (
                <label key={a.email} className="flex items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={ask.has(a.email)}
                    onChange={(e) => {
                      const s = new Set(ask);
                      if (e.target.checked) s.add(a.email);
                      else s.delete(a.email);
                      setAsk(s);
                    }}
                  />
                  {a.name ? `${a.name} · ` : ""}
                  {a.email}
                </label>
              ))
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={busy}>
            {busy && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}Save
            {ask.size > 0 ? " and send" : ""}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
