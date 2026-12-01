import { useCallback, useEffect, useState } from "react";
import {
  Ban,
  Loader2,
  Lock,
  MessageSquarePlus,
  PauseCircle,
  RotateCcw,
  ShieldAlert,
  Trash2,
  Unlock,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { getAccessToken } from "@/lib/access-token";
import { errorText } from "@/lib/app-error";
import {
  CLOSE_WAIT_DAYS,
  COMPANY_SERVICES,
  MAX_WAIT_DAYS,
  MIN_WAIT_DAYS,
  type CompanyService,
} from "@/lib/company-controls";
import {
  closeCompany,
  getCompanyControls,
  raiseCompanyQuestion,
  replyAsSamvadx,
  restoreCompany,
  setCompanyBlocked,
  setQuestionStatus,
  setServicePaused,
  type CompanyControls,
} from "@/lib/company-controls.server";
import { QuestionThread } from "@/components/company-questions/question-thread";

const day = (iso: string | null) =>
  iso
    ? new Date(iso.length === 10 ? `${iso}T00:00:00+05:30` : iso).toLocaleDateString("en-IN", {
        timeZone: "Asia/Kolkata",
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : "";

const STATE_BADGE = {
  active: { label: "Active", variant: "secondary" as const },
  blocked: { label: "Blocked", variant: "destructive" as const },
  closed: { label: "Closed", variant: "destructive" as const },
  erased: { label: "Erased", variant: "outline" as const },
};

/** Superadmin → company → Controls: block, close (erase later), pause services, questions. */
export function CompanyControlsTab({
  clientId,
  onChanged,
}: {
  clientId: string;
  onChanged?: () => void;
}) {
  const [c, setC] = useState<CompanyControls | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"block" | "close" | null>(null);
  const [reason, setReason] = useState("");
  const [waitDays, setWaitDays] = useState(CLOSE_WAIT_DAYS);
  const [confirmName, setConfirmName] = useState("");
  const [pauseReason, setPauseReason] = useState<Partial<Record<CompanyService, string>>>({});
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");

  const load = useCallback(async () => {
    try {
      setC(await getCompanyControls({ data: { accessToken: await getAccessToken(), clientId } }));
    } catch (e) {
      toast.error(errorText(e, "Could not load the controls"));
    }
  }, [clientId]);
  useEffect(() => {
    void load();
  }, [load]);

  const act = async (key: string, fn: (token: string) => Promise<unknown>, done: string) => {
    setBusy(key);
    try {
      await fn(await getAccessToken());
      toast.success(done);
      setDialog(null);
      setReason("");
      setConfirmName("");
      await load();
      onChanged?.();
    } catch (e) {
      toast.error(errorText(e, "That didn't work"));
    } finally {
      setBusy(null);
    }
  };

  if (!c)
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading…
      </div>
    );

  const erased = c.state === "erased";
  const paused = new Map(c.pauses.map((p) => [p.service, p]));

  return (
    <div className="space-y-6">
      {/* ---------------- Account status */}
      <Card>
        <CardHeader className="border-b border-border pb-3">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-primary" /> Account status
            <Badge variant={STATE_BADGE[c.state].variant}>{STATE_BADGE[c.state].label}</Badge>
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-4 space-y-4 text-sm">
          {c.state === "blocked" && (
            <p className="text-destructive">
              Blocked on {day(c.blockedAt)}. Reason shown to the company: {c.blockedReason}
            </p>
          )}
          {c.state === "closed" && (
            <p className="text-destructive">
              Closed on {day(c.closedAt)} ({c.closedReason}). Its data will be erased on{" "}
              <strong>{day(c.eraseAfter)}</strong> unless you restore it before then.
            </p>
          )}
          {erased && (
            <p className="text-muted-foreground">
              Data erased on {day(c.erasedAt)}. Invoices, payments, credit notes, wallets and
              contracts are kept.
            </p>
          )}

          {!erased && (
            <div className="grid gap-4 md:grid-cols-2">
              <div className="rounded-lg border border-border p-3 space-y-2">
                <p className="font-medium flex items-center gap-1.5">
                  <Ban className="h-4 w-4" /> Block
                </p>
                <p className="text-xs text-muted-foreground">
                  Everyone in the company is signed out and can't sign in; they see your reason.
                  Nothing is deleted. Unblock brings back every active user.
                </p>
                {c.state === "blocked" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="gap-1.5"
                    disabled={busy !== null}
                    onClick={() =>
                      act(
                        "unblock",
                        (t) =>
                          setCompanyBlocked({ data: { accessToken: t, clientId, blocked: false } }),
                        "Company unblocked",
                      )
                    }
                  >
                    <Unlock className="h-3.5 w-3.5" /> Unblock
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    className="gap-1.5 border-destructive/40 text-destructive hover:text-destructive"
                    disabled={busy !== null || c.state === "closed"}
                    onClick={() => setDialog("block")}
                  >
                    <Lock className="h-3.5 w-3.5" /> Block company
                  </Button>
                )}
              </div>
              <div className="rounded-lg border border-border p-3 space-y-2">
                <p className="font-medium flex items-center gap-1.5">
                  <Trash2 className="h-4 w-4" /> Delete (close)
                </p>
                <p className="text-xs text-muted-foreground">
                  Signs everyone out, hides the company from lists, and erases its borrowers, calls,
                  portfolios, lookups and users after a waiting period. Invoices, payments, credit
                  notes, wallets and contracts are kept. Restore any time before the erase date.
                </p>
                {c.state === "closed" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="gap-1.5"
                    disabled={busy !== null}
                    onClick={() =>
                      act(
                        "restore",
                        (t) => restoreCompany({ data: { accessToken: t, clientId } }),
                        "Company restored",
                      )
                    }
                  >
                    <RotateCcw className="h-3.5 w-3.5" /> Restore
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    className="gap-1.5 border-destructive/40 text-destructive hover:text-destructive"
                    disabled={busy !== null}
                    onClick={() => setDialog("close")}
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Delete company…
                  </Button>
                )}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* ---------------- Services */}
      {!erased && (
        <Card>
          <CardHeader className="border-b border-border pb-3">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <PauseCircle className="h-4 w-4 text-primary" /> Pause services
            </CardTitle>
            <p className="text-xs text-muted-foreground mt-0.5">
              A paused service is refused by the server for everyone in the company, with a message
              to contact SamvadX. Everything else keeps working.
            </p>
          </CardHeader>
          <CardContent className="pt-4 space-y-4">
            {COMPANY_SERVICES.map((s) => {
              const p = paused.get(s.id);
              return (
                <div
                  key={s.id}
                  className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium">
                      {s.label}{" "}
                      {p && (
                        <Badge variant="destructive" className="ml-1">
                          Paused
                        </Badge>
                      )}
                    </p>
                    <p className="text-xs text-muted-foreground">{s.detail}</p>
                    {p && (
                      <p className="text-xs text-muted-foreground">
                        Paused {day(p.pausedAt)}
                        {p.pausedBy ? ` by ${p.pausedBy}` : ""}
                        {p.reason ? ` — ${p.reason}` : ""}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {!p && (
                      <Input
                        value={pauseReason[s.id] ?? ""}
                        onChange={(e) => setPauseReason((r) => ({ ...r, [s.id]: e.target.value }))}
                        placeholder="Reason (optional)"
                        className="h-8 w-44 text-xs"
                        maxLength={500}
                      />
                    )}
                    <Label className="text-xs text-muted-foreground">{p ? "Paused" : "On"}</Label>
                    <Switch
                      checked={!p}
                      disabled={busy !== null}
                      onCheckedChange={(on) =>
                        act(
                          `svc-${s.id}`,
                          (t) =>
                            setServicePaused({
                              data: {
                                accessToken: t,
                                clientId,
                                service: s.id,
                                paused: !on,
                                reason: pauseReason[s.id],
                              },
                            }),
                          `${s.label} ${on ? "resumed" : "paused"}`,
                        )
                      }
                    />
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      {/* ---------------- Questions */}
      <Card>
        <CardHeader className="border-b border-border pb-3">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <MessageSquarePlus className="h-4 w-4 text-primary" /> Questions to the company
          </CardTitle>
          <p className="text-xs text-muted-foreground mt-0.5">
            Their admins ({c.activeAdmins} active) see it in the app under Admin → Questions with a
            notification, and by email once email is set up. Replies show here.
          </p>
        </CardHeader>
        <CardContent className="pt-4 space-y-4">
          {!erased && (
            <div className="space-y-2 rounded-lg border border-dashed border-border p-3">
              <Input
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Subject"
                className="h-8 text-sm"
                maxLength={200}
              />
              <Textarea
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="Your question"
                className="min-h-[80px] text-sm"
                maxLength={5000}
              />
              <Button
                size="sm"
                className="gap-1.5"
                disabled={busy !== null || !subject.trim() || !body.trim()}
                onClick={() =>
                  act(
                    "ask",
                    async (t) => {
                      await raiseCompanyQuestion({
                        data: {
                          accessToken: t,
                          clientId,
                          subject: subject.trim(),
                          body: body.trim(),
                        },
                      });
                      setSubject("");
                      setBody("");
                    },
                    "Question sent to the company's admins",
                  )
                }
              >
                {busy === "ask" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <MessageSquarePlus className="h-3.5 w-3.5" />
                )}
                Raise question
              </Button>
            </div>
          )}
          {c.questions.length === 0 ? (
            <p className="text-sm text-muted-foreground">No questions yet.</p>
          ) : (
            c.questions.map((q) => (
              <QuestionThread
                key={q.id}
                q={q}
                side="samvadx"
                onReply={
                  erased
                    ? undefined
                    : async (text) => {
                        try {
                          await replyAsSamvadx({
                            data: {
                              accessToken: await getAccessToken(),
                              questionId: q.id,
                              body: text,
                            },
                          });
                          await load();
                        } catch (e) {
                          toast.error(errorText(e, "Could not send the reply"));
                          throw e;
                        }
                      }
                }
                actions={
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 text-xs"
                    disabled={busy !== null}
                    onClick={() =>
                      act(
                        `q-${q.id}`,
                        (t) =>
                          setQuestionStatus({
                            data: {
                              accessToken: t,
                              questionId: q.id,
                              status: q.status === "closed" ? "open" : "closed",
                            },
                          }),
                        q.status === "closed" ? "Question reopened" : "Question closed",
                      )
                    }
                  >
                    {q.status === "closed" ? "Reopen" : "Close"}
                  </Button>
                }
              />
            ))
          )}
        </CardContent>
      </Card>

      {/* ---------------- Dialogs */}
      <Dialog open={dialog === "block"} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Block {c.companyName}?</DialogTitle>
            <DialogDescription>
              Every user is signed out now and can't sign in until you unblock. They see the reason
              below. No data is deleted.
            </DialogDescription>
          </DialogHeader>
          <Textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Reason (shown to the company)"
            maxLength={500}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={busy !== null || !reason.trim()}
              onClick={() =>
                act(
                  "block",
                  (t) =>
                    setCompanyBlocked({
                      data: { accessToken: t, clientId, blocked: true, reason: reason.trim() },
                    }),
                  "Company blocked",
                )
              }
            >
              {busy === "block" && <Loader2 className="h-4 w-4 animate-spin" />}
              Block
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === "close"} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete {c.companyName}?</DialogTitle>
            <DialogDescription>
              Everyone is signed out and the company is hidden from lists now. After the waiting
              period its borrowers, calls, recordings, portfolios, lookups, archives and users are
              erased for good. Invoices, payments, credit notes, wallets and contracts are kept. You
              can restore it until then.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <Textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Reason (for SamvadX's records)"
              maxLength={500}
            />
            <div className="flex items-center gap-2 text-sm">
              <Label htmlFor="wait">Erase after</Label>
              <Input
                id="wait"
                type="number"
                min={MIN_WAIT_DAYS}
                max={MAX_WAIT_DAYS}
                value={waitDays}
                onChange={(e) => setWaitDays(Number(e.target.value))}
                className="h-8 w-20"
              />
              <span className="text-muted-foreground">days</span>
            </div>
            <div className="space-y-1">
              <Label htmlFor="confirm" className="text-xs">
                Type <strong>{c.companyName}</strong> to confirm
              </Label>
              <Input
                id="confirm"
                value={confirmName}
                onChange={(e) => setConfirmName(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={
                busy !== null ||
                !reason.trim() ||
                !(waitDays >= MIN_WAIT_DAYS && waitDays <= MAX_WAIT_DAYS) ||
                confirmName.trim().toLowerCase() !== c.companyName.trim().toLowerCase()
              }
              onClick={() =>
                act(
                  "close",
                  (t) =>
                    closeCompany({
                      data: {
                        accessToken: t,
                        clientId,
                        reason: reason.trim(),
                        waitDays,
                        confirmName,
                      },
                    }),
                  "Company closed",
                )
              }
            >
              {busy === "close" && <Loader2 className="h-4 w-4 animate-spin" />}
              Delete company
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
