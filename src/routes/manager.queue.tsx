import { paidDateProblem } from "@/lib/paid-date";
import { todayIstKey } from "@/lib/date-filter";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BotMessageSquare,
  Phone,
  Users,
  ShieldAlert,
  Hash,
  PhoneOff,
  Loader2,
  Zap,
  Square,
  ListOrdered,
} from "lucide-react";
import { toast } from "sonner";
import { saveDispositionKeepingIt } from "@/lib/save-disposition";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { TELEPHONY_CALLER_IDS } from "@/lib/telephony/caller-ids";
import { formatINR, bucketOf, BUCKET_META, type Debtor } from "@/lib/mock-debtors";
import { useTeamAgents, type AgentRef } from "@/lib/team-store";
import { useCanCall, MANAGER_LOCAL_CALL_EVENT } from "@/lib/calling-access";
import { useActiveTeam } from "@/lib/active-team-store";
import {
  QUEUE_STATUS_META,
  OUTCOME_META,
  EMPTY_DISPOSITION,
  type QueueDebtor,
  type ActiveCall,
  type DispositionForm,
} from "@/lib/call-queue/types";
import { CallQueueContent } from "./dashboard.call-queue";
import { AiQueueTab } from "@/components/ai-calls/ai-queue-tab";
import { useAiWork } from "@/components/ai-calls/ai-live";
import type { AiQueue } from "@/lib/ai-queue-state";
import { DebtorProfile } from "@/components/debtor-profile";
import { ActiveCallPanel, ActiveCallModal } from "@/components/call-queue/active-call";
import {
  DialerModeBar,
  LiveCallsPanel,
  DialingBoard,
  ProductiveDialBoard,
} from "@/components/call-queue/dialer-boards";
import { useDialerRun } from "@/lib/dialer/use-dialer-run";
import { useSingleCall } from "@/lib/dialer/use-single-call";
import { useCallSession } from "@/lib/call-session";
import { fetchDialerAgentNumbers } from "@/lib/dialer/agent-pool";
import type { DialTarget } from "@/lib/dialer/engine";
import {
  getOpenEscalations,
  getOpenEscalationsForAgents,
  resolveEscalation,
  refreshEscalations,
  type Escalation,
} from "@/lib/escalation-store";
import {
  refreshDispositions,
  type DispositionRecord,
  type CallOutcome as StoredOutcome,
} from "@/lib/disposition-store";
import { commitmentDateProblem } from "@/lib/commitment-date";
import {
  createAdHocDebtor,
  getPortfolios,
  addDebtorPhone,
  DEFAULT_PORTFOLIO_SETTINGS,
  type CallMode,
} from "@/lib/portfolio-store";
import { useStorageSync } from "@/lib/storage-sync";
import { useAuth } from "@/lib/auth";
import { errorText } from "@/lib/app-error";

export const Route = createFileRoute("/manager/queue")({
  head: () => ({
    meta: [
      { title: "Call Queue · SamvadX" },
      {
        name: "description",
        content:
          "Live per-agent or combined whole-team queues, and the manager's own escalation queue.",
      },
    ],
  }),
  validateSearch: (search: Record<string, unknown>): { tab?: "ai" } =>
    search.tab === "ai" ? { tab: "ai" } : {},
  component: ManagerQueuePage,
});

/* ─── Agent Live View (read-only) ─────────────────────────────────────────── */

// Sentinel for "every team member's queue, merged" — not a real agent id, so it can never
// collide with one and never needs resetting just because the roster changed underneath it.
const ALL_AGENTS = "__all__";

function AgentLiveViewTab({
  agents,
  self,
  aiQueue,
}: {
  agents: AgentRef[];
  self?: AgentRef;
  /** Its test portfolios are in the AI Queue tab, so not in the manager's own accounts. */
  aiQueue: AiQueue;
}) {
  // Opens on the manager's own accounts when they may call (user, 2026-11-25: "add Productive
  // and Progressive Dial for managers") — the whole-team view hides both dial buttons.
  const [selected, setSelected] = useState<string>(self?.id ?? ALL_AGENTS);
  // "Managers can call" loads after the first render; open on My accounts once it arrives,
  // unless the manager has already picked a view.
  const picked = useRef(false);
  // A dialer is running on the queue shown: switching to someone else's under it would leave the
  // calls it answers without a screen.
  const [dialing, setDialing] = useState(false);
  useEffect(() => {
    if (self?.id && !picked.current) setSelected(self.id);
  }, [self?.id]);
  useEffect(() => {
    if (
      !dialing &&
      selected !== ALL_AGENTS &&
      selected !== self?.id &&
      !agents.some((a) => a.id === selected)
    ) {
      setSelected(ALL_AGENTS);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agents, dialing]);

  if (!agents.length && !dialing) {
    return (
      <p className="py-10 text-center text-sm text-muted-foreground">
        You don't have a team yet — ask an admin to add you to a team in Admin → Teams.
      </p>
    );
  }

  const viewingAll = selected === ALL_AGENTS;
  // "My accounts": the manager's own assigned accounts (their manager ID on the upload), worked
  // like an agent's queue — only where "Managers can call" is on (user, 2026-11-12).
  const viewingSelf = !!self && selected === self.id;
  const selectedAgent = viewingSelf ? self : agents.find((a) => a.id === selected);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <span className="text-sm font-medium text-foreground">Viewing:</span>
        <Select
          value={selected}
          disabled={dialing}
          onValueChange={(v) => {
            picked.current = true;
            setSelected(v);
          }}
        >
          <SelectTrigger className="h-9 w-64 text-sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_AGENTS}>All — whole team combined</SelectItem>
            {self && <SelectItem value={self.id}>My accounts (you)</SelectItem>}
            {agents.map((a) => (
              <SelectItem key={a.id} value={a.id}>
                {a.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {dialing && (
          <span className="text-xs text-muted-foreground">
            Stop the dialer to view someone else.
          </span>
        )}
      </div>
      <div className="rounded-lg border border-border bg-muted/30 px-4 py-2 text-xs text-muted-foreground">
        {viewingAll ? (
          <>
            Every account assigned to your {agents.length} team member
            {agents.length === 1 ? "" : "s"}, merged into one queue — same screen, same filters.
            Productive/Progressive bulk dial is turned off here since accounts can span different
            portfolios' settings; call a row directly instead
            {self ? (
              <>
                {" "}
                — or pick one agent, or <strong>My accounts (you)</strong>, above to use Productive
                and Progressive Dial
              </>
            ) : null}
            . Disposition/PTP logging still credits <strong>you</strong>, not whoever the account is
            assigned to.
          </>
        ) : viewingSelf ? (
          <>
            Your own accounts — the ones assigned to you. Call them like any agent: Call, Productive
            Dial, Progressive Dial and Manual Dial all work, borrowers who pick up are put through
            to your phone, and the calls are logged as yours.
          </>
        ) : (
          <>
            {selectedAgent?.name ?? "This agent"}&apos;s Call Queue — the same screen they work,
            with every filter, column and panel they have. You can call any account directly from
            here; the call, its disposition and any PTP are logged as <strong>your</strong> work,
            not theirs.
            {self
              ? " Productive and Progressive Dial work here too: borrowers who pick up come to your phone, and anyone a teammate is already calling is left out."
              : null}
          </>
        )}
      </div>
      <CallQueueContent
        agentId={viewingAll ? agents.map((a) => a.id) : selected}
        agentName={viewingAll ? "Whole Team" : selectedAgent?.name}
        withoutPortfolios={viewingSelf ? aiQueue.testPortfolioIds : undefined}
        aiQueue={aiQueue.available ? aiQueue : undefined}
        bulkDial={!!self && !viewingAll}
        onDialerActive={setDialing}
      />
    </div>
  );
}

/* ─── My Queue (manager's own assigned accounts + escalations + manual dial) ─── */

function MyQueueTab({
  managerId,
  managerName,
  startCall,
  hasActiveCall,
  teamAgentIds,
  aiQueue,
}: {
  /** The signed-in manager's own operational id (email) — a manager can now be assigned debtor
   * accounts directly (see withSelf in team-store.ts), same as any agent, so their own queue
   * belongs here too rather than only escalations/manual dial. */
  managerId: string;
  managerName: string;
  startCall: (debtor: QueueDebtor, escalationId: string | null, callerId?: string) => void;
  hasActiveCall: boolean;
  /** Emails of the agents this manager is responsible for; undefined for an admin, who is
   * org-wide on purpose. Scopes the queue so a manager only sees escalations raised by their
   * own agents. */
  teamAgentIds: string[] | undefined;
  aiQueue: AiQueue;
}) {
  const [escalations, setEscalations] = useState<Escalation[]>(() =>
    getOpenEscalationsForAgents(teamAgentIds),
  );
  const [profileDebtor, setProfileDebtor] = useState<Debtor | null>(null);
  const reload = useCallback(
    () => setEscalations(getOpenEscalationsForAgents(teamAgentIds)),
    [teamAgentIds],
  );
  useEffect(() => {
    reload();
    window.addEventListener("escalations-updated", reload);
    refreshEscalations();
    return () => window.removeEventListener("escalations-updated", reload);
  }, [reload]);
  useStorageSync(reload);

  const [manualNumber, setManualNumber] = useState("");
  const [manualName, setManualName] = useState("");
  const [manualCallerId, setManualCallerId] = useState<string>(TELEPHONY_CALLER_IDS[0] ?? "");
  const [dialingManual, setDialingManual] = useState(false);

  const callEscalation = (e: Escalation) => {
    startCall({ ...e.debtor, retained: false }, e.id);
  };

  const callManual = async () => {
    if (!manualNumber) return;
    const name = manualName || manualNumber;
    setDialingManual(true);
    try {
      // A manual dial isn't in any uploaded portfolio, so it needs its own debtors row —
      // otherwise logging a disposition against it would fail the call_logs FK constraint.
      const debtorId = await createAdHocDebtor(name, manualNumber);
      startCall(
        {
          id: debtorId,
          name,
          phone: manualNumber,
          loanAmount: 0,
          dpd: 0,
          aiScore: 0,
          scoreReason: "Manual dial by manager",
          lastContacted: null,
          portfolio: "Manual Dial",
          language: "English",
          queueStatus: "fresh",
          scheduledAt: "—",
        },
        null,
        manualCallerId,
      );
      setManualNumber("");
      setManualName("");
    } catch (e) {
      toast.error(errorText(e, "Failed to start manual dial"));
    } finally {
      setDialingManual(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Accounts assigned directly to the manager — same queue screen an agent works */}
      <div>
        <div className="mb-2 text-xs font-semibold text-muted-foreground uppercase tracking-wider">
          My Assigned Accounts
        </div>
        <CallQueueContent
          agentId={managerId}
          agentName={managerName}
          withoutPortfolios={aiQueue.testPortfolioIds}
          aiQueue={aiQueue.available ? aiQueue : undefined}
        />
      </div>

      {/* Manual dial */}
      <Card>
        <CardHeader className="pb-3 border-b border-border">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <Hash className="h-4 w-4 text-primary" />
            Manual Dial
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-4 flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground">Name (optional)</label>
            <Input
              placeholder="Debtor name"
              value={manualName}
              onChange={(e) => setManualName(e.target.value)}
              className="h-9 w-48"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground">Phone number</label>
            <Input
              placeholder="+91 XXXXX XXXXX"
              value={manualNumber}
              onChange={(e) => setManualNumber(e.target.value)}
              className="h-9 w-48 font-mono"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground">Caller ID</label>
            <Select value={manualCallerId} onValueChange={setManualCallerId}>
              <SelectTrigger className="h-9 w-40 text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TELEPHONY_CALLER_IDS.map((did) => (
                  <SelectItem key={did} value={did}>
                    {did}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button
            className="h-9 gap-1.5"
            disabled={!manualNumber || dialingManual || hasActiveCall}
            onClick={callManual}
          >
            {dialingManual ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Phone className="h-3.5 w-3.5" />
            )}
            Call Now
          </Button>
        </CardContent>
      </Card>

      {/* Escalations */}
      <Card>
        <CardHeader className="pb-3 border-b border-border">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-destructive" />
            Escalations
            <Badge variant="secondary" className="ml-auto text-[10px]">
              {escalations.length} open
            </Badge>
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {escalations.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              No open escalations — agent-escalated calls will appear here.
            </p>
          ) : (
            <div className="divide-y divide-border">
              {escalations.map((e) => (
                <div key={e.id} className="flex items-center gap-4 px-4 py-3">
                  {/* The whole account block opens the debtor profile — the same one the agent
                      sees — so a manager can read the history before deciding to call. */}
                  <button
                    type="button"
                    onClick={() => setProfileDebtor(e.debtor as unknown as Debtor)}
                    className="flex-1 min-w-0 text-left rounded-md -mx-1 px-1 py-0.5 transition-colors hover:bg-muted/50 focus:outline-none focus:ring-1 focus:ring-primary"
                    title={`Open ${e.debtor.name}'s profile`}
                  >
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-foreground underline-offset-2 hover:underline">
                        {e.debtor.name}
                      </span>
                      <Badge
                        variant="outline"
                        className={cn(
                          "text-[10px]",
                          e.priority === "critical"
                            ? "border-destructive/40 text-destructive bg-destructive/10"
                            : e.priority === "urgent"
                              ? "border-warning/40 text-warning-foreground bg-warning/10"
                              : "border-border text-muted-foreground",
                        )}
                      >
                        {e.priority}
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {e.reason} · from {e.agentName} · {formatINR(e.debtor.loanAmount)} outstanding
                    </p>
                    {e.notes && <p className="text-xs text-foreground/80 mt-0.5">{e.notes}</p>}
                  </button>
                  <Button
                    size="sm"
                    className="gap-1.5 flex-shrink-0"
                    disabled={hasActiveCall}
                    onClick={() => callEscalation(e)}
                  >
                    <Phone className="h-3.5 w-3.5" />
                    Call
                  </Button>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
      {/* Wrapped in a Sheet — this used to render bare inline with no slide-over chrome at all,
          a third, visually distinct debtor-profile look on top of the two the Debtors page and
          Call Queue already had before they were unified into one shared component. */}
      <Sheet
        open={!!profileDebtor}
        onOpenChange={(open) => {
          if (!open) setProfileDebtor(null);
        }}
      >
        <SheetContent
          side="right"
          className="w-full max-w-2xl p-0 overflow-hidden flex flex-col sm:max-w-2xl"
        >
          {profileDebtor && (
            <DebtorProfile d={profileDebtor} onClose={() => setProfileDebtor(null)} />
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

/* ─── page ───────────────────────────────────────────────────────────────── */

function ManagerQueuePage() {
  const { user } = useAuth();
  const managerId = user?.email ?? user?.id ?? "";
  const managerName = user?.name ?? "Manager";
  const { activeTeam } = useActiveTeam(managerId);
  const agents = useTeamAgents(activeTeam?.id);
  const canCall = useCanCall();
  // Above the tabs, so it keeps its place while the manager works My Queue.
  const { queue: aiQueue } = useAiWork();
  const aiLeft = aiQueue.items.filter(
    (i) => i.status === "waiting" || i.status === "calling",
  ).length;
  // Arriving here from the floating call bar (a Manual Dial call that ended, or Expand): open
  // My Queue, whose Call Queue renders that call's disposition screen. Agent Live View renders
  // nothing when the manager has no team yet.
  const { activeCall: sessionCall } = useCallSession();
  const [tab, setTab] = useState(() => (sessionCall ? "my" : "live"));
  // The AI bar's link, from any manager page.
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  useEffect(() => {
    if (search.tab !== "ai" || !aiQueue.available) return;
    setTab("ai");
    void navigate({ search: {}, replace: true });
  }, [search.tab, aiQueue.available, navigate]);
  // Admins are org-wide by design; a manager is scoped to their own agents so the badge
  // matches what My Queue actually lists.
  const teamAgentIds = useMemo(
    () => (user?.role === "admin" ? undefined : agents.map((a) => a.id)),
    [user?.role, agents],
  );
  const [openEscalations, setOpenEscalations] = useState(
    () => getOpenEscalationsForAgents(teamAgentIds).length,
  );
  useEffect(() => {
    const reload = () => setOpenEscalations(getOpenEscalationsForAgents(teamAgentIds).length);
    window.addEventListener("escalations-updated", reload);
    refreshEscalations();
    return () => window.removeEventListener("escalations-updated", reload);
  }, []);
  useStorageSync(() => setOpenEscalations(getOpenEscalationsForAgents(teamAgentIds).length));

  // Active-call state lives here (not inside a single tab) so a call started from Agent
  // Live View or My Queue keeps its panel visible even if the manager switches tabs mid-call.
  const [activeCall, setActiveCall] = useState<ActiveCall | null>(null);
  // Tell the Manual Dial dock a call is up here (it can't see this page's own call state).
  const hasLocalCall = !!activeCall;
  useEffect(() => {
    window.dispatchEvent(new CustomEvent(MANAGER_LOCAL_CALL_EVENT, { detail: hasLocalCall }));
  }, [hasLocalCall]);
  useEffect(
    () => () => {
      window.dispatchEvent(new CustomEvent(MANAGER_LOCAL_CALL_EVENT, { detail: false }));
    },
    [],
  );
  // Profile of the borrower on the call, opened by clicking their name on the call screen.
  const [callProfile, setCallProfile] = useState<Debtor | null>(null);
  const [activeEscalationId, setActiveEscalationId] = useState<string | null>(null);
  const [disposition, setDisposition] = useState<DispositionForm>(EMPTY_DISPOSITION);
  // Places a real call through the telephony provider (mode: "server") — this used to be a fake
  // setTimeout(3000ms) that flipped straight to "connected" with no provider call at all,
  // which is why manager-initiated calls (manual dial, escalation calls) never actually rang.
  const singleCall = useSingleCall(setActiveCall, { mode: "server" });

  const startCall = (debtor: QueueDebtor, escalationId: string | null, callerId?: string) => {
    singleCall.reset();
    setActiveEscalationId(escalationId);
    setActiveCall({
      debtor,
      phase: "ringing",
      view: "panel",
      elapsed: 0,
    });
    setDisposition(EMPTY_DISPOSITION);
    singleCall.dial(debtor, { callerId });
  };

  const endCall = () => singleCall.hangup(activeCall?.providerCallId, "manager_end_button");

  const handleAddPhone = async (phone: string) => {
    if (!activeCall) return;
    try {
      await addDebtorPhone(activeCall.debtor.id, phone);
      setActiveCall((c) =>
        c
          ? { ...c, debtor: { ...c.debtor, altPhones: [...(c.debtor.altPhones ?? []), phone] } }
          : c,
      );
      toast.success("Number added");
    } catch (e) {
      toast.error(errorText(e, "Failed to add number"));
      throw e;
    }
  };

  const handleCallNumber = (phone: string) => {
    if (!activeCall) return;
    startCall({ ...activeCall.debtor, phone }, activeEscalationId);
  };

  // `override` = fields filled in the same click (the ringing row's "No answer — save").
  const submitDisposition = (override?: Partial<DispositionForm>) =>
    saveDispositionForm(override ? { ...disposition, ...override } : disposition);
  const saveDispositionForm = (disposition: DispositionForm) => {
    if (!disposition.outcome) {
      toast.error("Select an outcome before submitting");
      return;
    }
    if (disposition.outcome === "partial_paid" && !(parseFloat(disposition.paidAmount) > 0)) {
      toast.error("Enter the amount paid now");
      return;
    }
    if (disposition.outcome === "paid" || disposition.outcome === "partial_paid") {
      const problem = paidDateProblem(disposition.paidDate, todayIstKey());
      if (problem) {
        toast.error(problem);
        return;
      }
    }
    // A date in the past lands straight in "overdue" and escalates; one typed with a wrong year
    // never comes due.
    {
      const problem = commitmentDateProblem(
        disposition.outcome === "promised" || disposition.outcome === "partial_paid"
          ? disposition.ptpDate
          : disposition.outcome === "callback"
            ? disposition.callbackDate
            : disposition.outcome === "settlement"
              ? disposition.settlementDate
              : "",
      );
      if (problem) {
        toast.error(problem);
        return;
      }
    }
    const settlementAmount =
      disposition.outcome === "settlement"
        ? parseFloat(disposition.settlementAmount.replace(/,/g, "")) || undefined
        : undefined;
    const owed = activeCall?.debtor.loanAmount ?? 0;
    if (settlementAmount && owed > 0 && settlementAmount > owed) {
      toast.error(`The settlement can't be more than the ${formatINR(owed)} owed`);
      return;
    }
    if (activeCall) {
      const debtor = activeCall.debtor;
      const now = new Date();
      const record: DispositionRecord = {
        id: crypto.randomUUID(),
        debtorId: debtor.id,
        debtorName: debtor.name,
        phone: debtor.phone,
        agentId: managerId,
        agentName: managerName,
        portfolioName: debtor.portfolio,
        outcome: disposition.outcome as StoredOutcome,
        reason: disposition.reason || undefined,
        notes: disposition.notes,
        ptpAmount: disposition.ptpAmount ? parseFloat(disposition.ptpAmount) : undefined,
        ptpDate: disposition.ptpDate || undefined,
        ptpTime: disposition.ptpTime || undefined,
        // Only meaningful on a callback; the escalation chain reads these to know when a
        // promised call-back was due.
        callbackDate: disposition.callbackDate || undefined,
        callbackTime: disposition.callbackTime || undefined,
        paidAmount: disposition.paidAmount ? parseFloat(disposition.paidAmount) : undefined,
        paidRef: disposition.paidRef || undefined,
        paidDate: disposition.paidDate || undefined,
        settlementAmount,
        settlementDate: disposition.settlementDate || undefined,
        loanAmount: debtor.loanAmount,
        dpd: debtor.dpd,
        dialMode: activeCall.dialMode ?? "single",
        recordingUrl: activeCall.recordingUrl,
        doNotCall: disposition.doNotCall,
        providerCallId: activeCall.providerCallId,
        time: now.toISOString(),
      };
      const escalationId = activeEscalationId;
      const savedAs =
        OUTCOME_META[record.outcome as keyof typeof OUTCOME_META]?.label ?? record.outcome;
      void saveDispositionKeepingIt(record, () => {
        toast.success(`Call logged — ${savedAs}`);
        if (escalationId) {
          resolveEscalation(escalationId).catch((e) =>
            toast.error(errorText(e, "Failed to resolve escalation")),
          );
        }
      });
    }
    setActiveCall(null);
    setActiveEscalationId(null);
  };

  return (
    <div className="space-y-6">
      <div className="animate-in fade-in slide-in-from-top-4 duration-500">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">Call Queue</h1>
        <p className="text-sm text-muted-foreground">
          Live per-agent queues, a team-wide overview, and your own escalation queue.
        </p>
      </div>

      <Tabs value={tab} onValueChange={setTab} className="w-full">
        <TabsList>
          <TabsTrigger value="live" className="gap-1.5">
            <Users className="h-3.5 w-3.5" />
            Agent Live View
          </TabsTrigger>
          <TabsTrigger value="my" className="gap-1.5">
            <PhoneOff className="h-3.5 w-3.5" />
            My Queue
            {openEscalations > 0 && (
              <Badge variant="destructive" className="ml-1 h-4 px-1.5 text-[10px]">
                {openEscalations}
              </Badge>
            )}
          </TabsTrigger>
          {aiQueue.available && (
            <TabsTrigger value="ai" className="gap-1.5">
              <BotMessageSquare className="h-3.5 w-3.5" />
              AI Queue
              {aiLeft > 0 && (
                <Badge variant="secondary" className="ml-1 h-4 px-1.5 text-[10px]">
                  {aiLeft}
                </Badge>
              )}
            </TabsTrigger>
          )}
        </TabsList>

        <TabsContent value="live" className="mt-4">
          <AgentLiveViewTab
            agents={agents}
            self={canCall ? ({ id: managerId, name: managerName } as AgentRef) : undefined}
            aiQueue={aiQueue}
          />
        </TabsContent>
        <TabsContent value="my" className="mt-4">
          <MyQueueTab
            managerId={managerId}
            managerName={managerName}
            startCall={startCall}
            hasActiveCall={!!activeCall}
            teamAgentIds={teamAgentIds}
            aiQueue={aiQueue}
          />
        </TabsContent>
        {aiQueue.available && (
          <TabsContent value="ai" className="mt-4">
            <AiQueueTab managerId={managerId} agentIds={agents.map((a) => a.id)} />
          </TabsContent>
        )}
      </Tabs>

      {activeCall && activeCall.view === "panel" && (
        <ActiveCallPanel
          call={activeCall}
          disposition={disposition}
          onDisposition={setDisposition}
          onMarkAnswered={() =>
            setActiveCall((c) => (c && c.phase === "ringing" ? { ...c, phase: "connected" } : c))
          }
          onToggleRingingDetails={() =>
            setActiveCall((c) => (c ? { ...c, expandRinging: !c.expandRinging } : c))
          }
          onEnd={endCall}
          onSubmit={submitDisposition}
          onSwitchView={() => setActiveCall((c) => (c ? { ...c, view: "modal" } : null))}
          onAddPhone={handleAddPhone}
          onCallNumber={handleCallNumber}
          onOpenProfile={() => setCallProfile(activeCall.debtor as unknown as Debtor)}
        />
      )}
      {activeCall && activeCall.view === "modal" && (
        <ActiveCallModal
          call={activeCall}
          disposition={disposition}
          onDisposition={setDisposition}
          onMarkAnswered={() =>
            setActiveCall((c) => (c && c.phase === "ringing" ? { ...c, phase: "connected" } : c))
          }
          onToggleRingingDetails={() =>
            setActiveCall((c) => (c ? { ...c, expandRinging: !c.expandRinging } : c))
          }
          onEnd={endCall}
          onSubmit={submitDisposition}
          onSwitchView={() => setActiveCall((c) => (c ? { ...c, view: "panel" } : null))}
          onAddPhone={handleAddPhone}
          onCallNumber={handleCallNumber}
          onOpenProfile={() => setCallProfile(activeCall.debtor as unknown as Debtor)}
        />
      )}
      <Sheet
        open={!!callProfile}
        onOpenChange={(open) => {
          if (!open) setCallProfile(null);
        }}
      >
        <SheetContent
          side="right"
          className="w-full max-w-2xl p-0 overflow-hidden flex flex-col sm:max-w-2xl"
        >
          {callProfile && <DebtorProfile d={callProfile} onClose={() => setCallProfile(null)} />}
        </SheetContent>
      </Sheet>
    </div>
  );
}
