import { paidDateProblem } from "@/lib/paid-date";
import {
  currentRound,
  isRoundDone,
  nextRound,
  roundStorageKey,
  type DialRound,
} from "@/lib/dialer/dial-rounds";
import { createFileRoute, Link } from "@tanstack/react-router";
import React, { useState, useMemo, useEffect, useRef } from "react";
import {
  CalendarClock,
  Phone,
  PhoneCall,
  MessageCircle,
  Search,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Square,
  ChevronDown,
  X,
  Clock,
  Check,
  PhoneForwarded,
  ArrowRightLeft,
  Hash,
  Zap,
  Bell,
  Filter,
  FileDown,
  ListOrdered,
  Loader2,
  Pause,
  Play,
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

import { Sheet, SheetContent } from "@/components/ui/sheet";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { todayIstKey } from "@/lib/date-filter";
import { setAgentStatus } from "@/lib/agent-presence-store";
import { bucketOf, formatINR, type DPDBucket, BUCKET_META } from "@/lib/mock-debtors";
import {
  addDebtorPhone,
  DEFAULT_PORTFOLIO_SETTINGS,
  type CallMode,
  findDebtorByLoanReference,
} from "@/lib/portfolio-store";
import { formatISTDate } from "@/lib/agent-time-stats";
import { useDialerRun } from "@/lib/dialer/use-dialer-run";
import { settingsForMixedRun } from "@/lib/telephony/predictive-rules";
import { useProgressiveDial } from "@/lib/dialer/use-progressive-dial";
import { ProgressiveStrip } from "@/components/call-queue/progressive-strip";
import { checkDoNotCall, isCalledElsewhere, setWrapUp } from "@/lib/telephony-actions.server";
import { getAccessToken as getProgressiveToken } from "@/lib/access-token";
import { getPhoneExtension } from "@/lib/telephony/phone-status";
import type { DialTarget } from "@/lib/dialer/engine";
import { fetchDialerAgentNumbers } from "@/lib/dialer/agent-pool";
import { useSingleCall } from "@/lib/dialer/use-single-call";
import {
  QUEUE_FILTERS,
  OUTCOME_META,
  OUTCOME_REASONS,
  QUEUE_STATUS_META,
  dialModeFromDialerMode,
  type DialMode,
  STATUS_META,
  PRODUCTIVE_STATUSES,
  NON_PRODUCTIVE_STATUSES,
  type QueueFilter,
  type ProdFilter,
  type QueueSortKey,
  type CallOutcome,
  type ActiveCall,
  type DispositionForm,
  type QueueDebtor,
  type LiveCallEntry,
  type AgentStatus,
} from "@/lib/call-queue/types";
// Re-export the shared types/consts so existing importers of this route file keep working.
export * from "@/lib/call-queue/types";
import { exportCSV } from "@/lib/call-queue/mock-data";
import {
  ActiveCallPanel,
  ActiveCallModal,
  SectionLabel,
  PTPTracker,
  EscalationModal,
} from "@/components/call-queue/active-call";
import { DebtorProfile } from "@/components/debtor-profile";
import { AiProgress, AiRowBadge, AiRowButton } from "@/components/ai-calls/ai-queue-panel";
import type { AiQueue } from "@/lib/ai-queue-state";
import { ScheduleCampaign } from "@/components/ai-calls/ai-campaigns";
import { AI_QUEUE_MAX, aiQueueDuration, inAiPill, type AiPill } from "@/lib/ai-agent/live-rules";
import { Checkbox } from "@/components/ui/checkbox";
// Re-export so existing importers of this route file (e.g. manager.queue.tsx) keep working —
// these live in proper shared modules now, not in this route file.
export { ActiveCallPanel, ActiveCallModal } from "@/components/call-queue/active-call";
export { buildAssignedQueue } from "@/lib/call-queue/build-queue";
import { getVisiblePortfolioMeta, refreshVisiblePortfolioMeta } from "@/lib/scoped-debtors";
export {
  DialerModeBar,
  DialingBoard,
  ProductiveDialBoard,
  LiveCallsPanel,
} from "@/components/call-queue/dialer-boards";
import {
  DialerModeBar,
  DialingBoard,
  WaitingBanner,
  type WaitingActions,
  ProductiveDialBoard,
  LiveCallsPanel,
} from "@/components/call-queue/dialer-boards";
import {
  saveDisposition,
  isUuid,
  getAgentDispositions,
  getAgentsDispositions,
  getPtpFollowups,
  getTeamPtpFollowups,
  ptpFollowupsInPortfolio,
  refreshDispositions,
  type DispositionRecord,
  type CallOutcome as StoredOutcome,
} from "@/lib/disposition-store";
import { commitmentDateProblem } from "@/lib/commitment-date";

import { useAuth } from "@/lib/auth";
import { useCallSession } from "@/lib/call-session";
import { toast } from "sonner";
import { saveDispositionKeepingIt } from "@/lib/save-disposition";
import { TELEPHONY_CALLER_IDS } from "@/lib/telephony/caller-ids";
import { ListPager, serverPaged, useServerPage } from "@/components/list-pager";
import {
  countBy,
  fetchAllDebtorRows,
  INTENSITY_BANDS,
  SCHEDULED_FILTERS,
  sumFacets,
  useDebtorList,
  type DebtorQuery,
  type IntensityBand,
  type ScheduledFilter,
  type FacetDim,
  type FacetGroup,
} from "@/lib/debtor-page-store";
import { errorText } from "@/lib/app-error";

/** Everything the page's counts are built from, in one facet request. */
const QUEUE_FACET_DIMS: FacetDim[] = [
  "portfolio_id",
  "queue_status",
  "retained",
  "bucket",
  "own_outcome",
  "own_reason",
];

export const Route = createFileRoute("/dashboard/call-queue")({
  head: () => ({
    meta: [
      { title: "Call Queue · SamvadX" },
      {
        name: "description",
        content: "Agent and AI call queue with filters and full call history.",
      },
    ],
  }),
  // Accept an optional ?filter= so dashboard cards can deep-link into a pre-filtered queue
  validateSearch: (search: Record<string, unknown>): { filter?: QueueFilter } => {
    const f = search.filter;
    return typeof f === "string" && (QUEUE_FILTERS as readonly string[]).includes(f)
      ? { filter: f as QueueFilter }
      : {};
  },
  component: CallQueuePage,
});

// ─── Metadata ─────────────────────────────────────────────────────────────────

// ─── Main page ────────────────────────────────────────────────────────────────

/** Route wrapper — the signed-in agent's own, fully interactive queue.
 *
 * Route.useSearch() lives HERE and not inside CallQueueContent. It resolves against the
 * /dashboard/call-queue match, so calling it from a component rendered under a different
 * route — which is exactly what the manager's Agent Live View does — throws
 * "Invariant failed" and takes the whole page down. The wrapper is the only place that is
 * guaranteed to be on this route, so the search param is read here and passed down. */

function CallQueuePage() {
  const { filter } = Route.useSearch();
  return <CallQueueContent initialFilter={filter} />;
}

/**
 * The whole Call Queue screen, reused read-only by the manager's Agent Live View.
 *
 * Two identities, deliberately separate — conflating them is what made the manager's view
 * unsafe to dial from in the first place:
 *
 *   agentId / agentName        WHOSE BOOK IS ON SCREEN. Defaults to the signed-in user, so
 *                              the agent's own route is unchanged. The manager's Agent Live
 *                              View passes the selected agent, rendering their real queue —
 *                              every filter, column, pill and panel.
 *
 *   actingAgentId / -Name      WHO IS PLACING THE CALL. Always the signed-in user, never the
 *                              prop. Dispositions, reminders and escalations are written
 *                              against this, so a manager dialling from an agent's queue is
 *                              recorded as the manager's own work rather than silently
 *                              credited to the agent whose screen they happen to be reading.
 *
 * Side effects that write on the agent's behalf (PTP miss escalation, the due-reminder
 * poller) run only when those two identities are the same — otherwise merely opening this
 * tab would fire them under the viewed agent's name.
 */
/** Whole seconds between two ISO instants, or undefined when either is missing or the pair is
 * nonsensical. Undefined means "not recorded" and must never be reported as zero. */
function secondsBetween(from: string | undefined, to: string | undefined): number | undefined {
  if (!from || !to) return undefined;
  const a = new Date(from).getTime();
  const b = new Date(to).getTime();
  if (Number.isNaN(a) || Number.isNaN(b) || b < a) return undefined;
  return Math.round((b - a) / 1000);
}

export function CallQueueContent({
  agentId: agentIdProp,
  agentName: agentNameProp,
  initialFilter,
  withoutPortfolios,
  aiQueue,
  aiPortfolio,
  onCampaignSaved,
  bulkDial = false,
  onDialerActive,
}: {
  /** A single agent's own book, or (the manager combined "whole team" view) every agent in the
   * list merged into one queue — see buildAssignedQueue in build-queue.ts. */
  agentId?: string | string[];
  agentName?: string;
  /** Seeds the status pill from ?filter=. Supplied by the route wrapper — this component must
   * never read route search itself, see CallQueuePage. */
  initialFilter?: QueueFilter;
  /** Portfolios left out: the ones in the manager's AI Queue tab, so the AI and the manager never
   * ring the same borrower. */
  withoutPortfolios?: string[];
  /** Managers with AI calls: rows show what the AI is doing with them. */
  aiQueue?: AiQueue;
  /** The AI Queue tab: this same screen, for this portfolio, with the AI doing the calling. */
  aiPortfolio?: { id: string; name: string; isTest: boolean };
  /** AI mode: a campaign was scheduled from these accounts. */
  onCampaignSaved?: () => void;
  /** A manager who may call, looking at an agent's or the whole team's queue: both dialers work. */
  bulkDial?: boolean;
  /** Told when a dialer starts or stops here. */
  onDialerActive?: (active: boolean) => void;
} = {}) {
  const { user } = useAuth();
  // Operational identity is the account email (matches the roster + assignments)
  const actingAgentId = user?.email ?? user?.id ?? "AGT-ANON";
  const actingAgentName = user?.name ?? "Agent";
  const agentId = agentIdProp ?? actingAgentId;
  const agentName = agentNameProp ?? actingAgentName;
  const isCombined = Array.isArray(agentId);
  /** True on an agent's own queue; false when a manager is reading someone else's (or the
   * combined multi-agent view, which is never "self"). */
  const isSelf = !isCombined && agentId === actingAgentId;
  /** Both dialers may run here: your own queue, or one agent's or the whole team's for a manager
   *  who may call (user, 2026-12-23). Always on the viewer's own phone, and logged as the viewer's calls. */
  const canRunDialer = isSelf || bulkDial;
  // Stable primitive for effect deps — agentId itself may be a fresh array reference every
  // render (the caller mapping agents -> ids inline), which would otherwise reload/re-fire
  // every effect below on every render instead of only when the actual membership changes.
  const agentKey = isCombined ? agentId.slice().sort().join(",") : agentId;
  // Portfolio names and dialer settings — the small portfolios table, no debtor rows.
  const [portfolioMeta, setPortfolioMeta] = useState(() => getVisiblePortfolioMeta());
  useEffect(() => {
    const load = () => setPortfolioMeta(getVisiblePortfolioMeta());
    const refetch = () => void refreshVisiblePortfolioMeta();
    window.addEventListener("visible-portfolio-meta-updated", load);
    window.addEventListener("portfolios-updated", refetch);
    refetch();
    return () => {
      window.removeEventListener("visible-portfolio-meta-updated", load);
      window.removeEventListener("portfolios-updated", refetch);
    };
  }, []);

  // Every Call Queue view — an agent's own, a manager reading one agent, or the "whole team"
  // combined view — is scoped by assigned_agent_id, never by portfolio/team membership.
  //
  // The database filters, sorts, pages and counts the queue (debtor-page-store.ts,
  // migrations/20261013_debtor_list_page.sql); this screen holds one page of ≤100 rows plus the
  // counts. It used to download the whole book first (5,086 rows for the largest agent on
  // 2026-10-13, more for a combined team view) and do all of that in the browser.
  // extraHead: the one list that renders bank-file columns (see extraColumns below).
  const aiMode = !!aiPortfolio && !!aiQueue;
  const aiPortfolioId = aiPortfolio?.id;
  const left = withoutPortfolios?.join();
  const scope = left
    ? portfolioMeta
        .filter((p) => !left.includes(p.id) && !p.closedAt)
        .map((p) => p.id)
        .join()
    : "";
  const baseQuery = useMemo<DebtorQuery>(
    () => ({
      ...(left ? { portfolioIds: scope ? scope.split(",") : [] } : {}),
      ...(aiPortfolioId ? { portfolioIds: [aiPortfolioId], withAi: true } : {}),
      agents: isCombined ? agentId : [agentId],
      // A closed (or past its end date) portfolio's cycle is over — whoever wasn't carried
      // forward via an approved retention request was recalled by the bank. A bank paid-file
      // upload moves status to 'paid' without a disposition; those leave the queue too.
      openOnly: true,
      excludePaid: true,
      queue: true,
      extraHead: true,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [agentKey, left, scope, aiPortfolioId],
  );

  // Agent availability status
  const [status, setStatus] = useState<AgentStatus>("available");
  const [statusOpen, setStatusOpen] = useState(false);
  const statusMeta = STATUS_META[status];

  // Which portfolio the agent/manager is looking at. Applied to the queue itself (not just the
  // table) so counts, the dialer and the "primary portfolio" dialer settings below all follow
  // the selection. "all" = every portfolio.
  const [portfolioFilter, setPortfolioFilter] = useState<string>("all");
  const [prodFilter, setProdFilter] = useState<ProdFilter>("all");
  const [queueFilter, setQueueFilter] = useState<QueueFilter>(initialFilter ?? "all");
  const [bucketFilter, setBucketFilter] = useState<DPDBucket | "all">("all");
  const [bucketDropOpen, setBucketDropOpen] = useState(false);
  const [dispositionFilter, setDispositionFilter] = useState<CallOutcome | "all">("all");
  // Narrows within the chosen outcome (e.g. Refused → "Broken Promise to Pay"). Reset to "all"
  // whenever the outcome itself changes, since a reason from a different outcome's list would
  // silently match nothing.
  const [reasonFilter, setReasonFilter] = useState<string | "all">("all");
  // Leaving the No Answer pill drops a reason picked from its reason pills, so another status
  // isn't silently narrowed to "last outcome No Answer".
  const prevQueueFilter = useRef(queueFilter);
  useEffect(() => {
    if (prevQueueFilter.current === "no_answer" && queueFilter !== "no_answer") {
      if (dispositionFilter === "no_answer") {
        setDispositionFilter("all");
        setReasonFilter("all");
      }
    }
    prevQueueFilter.current = queueFilter;
  }, [queueFilter, dispositionFilter]);
  const [dispositionDropOpen, setDispositionDropOpen] = useState(false);
  const [expandedDispositionOutcome, setExpandedDispositionOutcome] = useState<CallOutcome | null>(
    null,
  );
  const [queueSearch, setQueueSearch] = useState("");

  // Queue table column sort + filters
  const [qSortKey, setQSortKey] = useState<QueueSortKey | null>(null);
  const [qSortDir, setQSortDir] = useState<"asc" | "desc">("asc");
  const [filterOutstanding, setFilterOutstanding] = useState<"all" | "lt1L" | "1to5L" | "gt5L">(
    "all",
  );
  const [filterDpd, setFilterDpd] = useState<"all" | "lt30" | "30to60" | "61to90" | "gt90">("all");
  const [filterScore, setFilterScore] = useState<"all" | "high" | "mid" | "low">("all");
  const [filterStatus, setFilterStatus] = useState<QueueDebtor["queueStatus"] | "all">("all");
  // "Intensity" = times the account has been called (user, 2026-11-25) — lets agents work the
  // least-called accounts first.
  const [filterIntensity, setFilterIntensity] = useState<IntensityBand | "all">("all");
  // Phone, Scheduled and every bank-file column have a filter too (user, 2026-12-18), all done
  // by debtor_list in SQL.
  const [filterPhone, setFilterPhone] = useState("");
  const [filterScheduled, setFilterScheduled] = useState<ScheduledFilter | "all">("all");
  const [extraFilters, setExtraFilters] = useState<Record<string, string>>({});
  const setExtraFilter = (col: string, v: string) =>
    setExtraFilters((was) => {
      const next = { ...was };
      if (v.trim()) next[col] = v.trim();
      else delete next[col];
      return next;
    });
  const [openColFilter, setOpenColFilter] = useState<string | null>(null);

  const toggleQSort = (key: QueueSortKey) => {
    if (qSortKey === key) setQSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setQSortKey(key);
      setQSortDir("asc");
    }
    setOpenColFilter(null);
  };

  // Typing shouldn't send a request per keystroke.
  const [debouncedSearch, setDebouncedSearch] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(queueSearch), 250);
    return () => clearTimeout(t);
  }, [queueSearch]);

  // Productive / status pill / Status column all narrow the same thing — the queue status — so
  // they are sent as one allowed set (their intersection).
  const queueStatuses = useMemo(() => {
    let set: QueueDebtor["queueStatus"][] | undefined;
    const narrow = (allowed: QueueDebtor["queueStatus"][]) => {
      set = set ? set.filter((x) => allowed.includes(x)) : [...allowed];
    };
    if (prodFilter === "productive") narrow(PRODUCTIVE_STATUSES);
    else if (prodFilter === "non_productive") narrow(NON_PRODUCTIVE_STATUSES);
    if (queueFilter !== "all" && queueFilter !== "retained" && queueFilter in QUEUE_STATUS_META)
      narrow([queueFilter as QueueDebtor["queueStatus"]]);
    if (filterStatus !== "all") narrow([filterStatus]);
    return set;
  }, [prodFilter, queueFilter, filterStatus]);

  // Facets come back for the whole queue, so the portfolio filter is checked against them
  // here; a selection that no longer exists (portfolio closed, accounts reassigned) falls back
  // to all rather than leaving the queue empty behind a stale filter.
  const [facetsForFilter, setFacetsForFilter] = useState<FacetGroup[] | undefined>(undefined);
  const portfolioCounts = useMemo(
    () => countBy(facetsForFilter, "portfolio_id"),
    [facetsForFilter],
  );
  const activePortfolioFilter =
    portfolioFilter !== "all" && (!facetsForFilter || portfolioCounts.has(portfolioFilter))
      ? portfolioFilter
      : "all";

  // AI Queue: narrowed to today's accounts with this AI result, and the ticked accounts.
  const [aiPill, setAiPill] = useState<AiPill | null>(null);
  const pillIds =
    aiMode && aiPill
      ? [...new Set(aiQueue.items.filter((i) => inAiPill(i, aiPill)).map((i) => i.debtorId))].join()
      : null;
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [aiStarting, setAiStarting] = useState(false);
  useEffect(() => setPicked(new Set()), [agentKey, aiPortfolioId]);
  const pick = (ids: string[], on: boolean) =>
    setPicked((was) => {
      const next = new Set(was);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  const queueQuery = useMemo<DebtorQuery>(
    () => ({
      ...baseQuery,
      pickIds: pillIds === null ? undefined : pillIds ? pillIds.split(",") : [],
      portfolioId: activePortfolioFilter === "all" ? undefined : activePortfolioFilter,
      search: debouncedSearch.trim() || undefined,
      bucket: bucketFilter === "all" ? undefined : bucketFilter,
      // The Disposition filter: the latest outcome logged by this queue's agent(s).
      ownOutcome: dispositionFilter === "all" ? undefined : dispositionFilter,
      ownReason: reasonFilter === "all" ? undefined : reasonFilter,
      retained: queueFilter === "retained" || undefined,
      queueStatuses,
      outstanding: filterOutstanding === "all" ? undefined : filterOutstanding,
      dpdBand: filterDpd === "all" ? undefined : filterDpd,
      scoreBand: filterScore === "all" ? undefined : filterScore,
      intensity: filterIntensity === "all" ? undefined : filterIntensity,
      phone: filterPhone || undefined,
      scheduled: filterScheduled === "all" ? undefined : filterScheduled,
      extraFilters: Object.keys(extraFilters).length ? extraFilters : undefined,
      sort: qSortKey ?? undefined,
      dir: qSortKey ? qSortDir : undefined,
    }),
    [
      baseQuery,
      pillIds,
      activePortfolioFilter,
      debouncedSearch,
      bucketFilter,
      dispositionFilter,
      reasonFilter,
      queueFilter,
      queueStatuses,
      filterOutstanding,
      filterDpd,
      filterScore,
      filterIntensity,
      filterPhone,
      filterScheduled,
      extraFilters,
      qSortKey,
      qSortDir,
    ],
  );
  // A filter/sort/search change goes back to page 1; a background refresh or a saved
  // disposition does not.
  const [queuePage, setQueuePage] = useServerPage(JSON.stringify([agentKey, queueQuery]));
  const queueList = useDebtorList(queueQuery, queuePage, QUEUE_FACET_DIMS);
  const facets = queueList.facets;
  useEffect(() => setFacetsForFilter(facets), [facets]);
  const queueRows: QueueDebtor[] = queueList.rows;
  const queuePaged = serverPaged(queueRows, queuePage, setQueuePage, queueList.total);
  useEffect(() => {
    if (queueList.total !== undefined && queuePage > 0 && queuePage >= queuePaged.pageCount)
      setQueuePage(queuePaged.pageCount - 1);
  }, [queueList.total, queuePage, queuePaged.pageCount, setQueuePage]);

  const portfolioName_ = (id: string) =>
    portfolioMeta.find((p) => p.id === id)?.name ?? "Portfolio";
  const portfolioOptions = Array.from(portfolioCounts, ([id, count]) => ({
    id,
    count,
    name: portfolioName_(id),
  })).sort((a, b) => a.name.localeCompare(b.name));
  const fullQueueCount = sumFacets(facets).n;
  const inPortfolio = (g: FacetGroup) =>
    activePortfolioFilter === "all" || g.portfolio_id === activePortfolioFilter;

  // dispositions-updated drives the row badges and the PTP tracker (the dispositions cache);
  // the list itself re-fetches on it inside useDebtorList.
  useEffect(() => {
    refreshDispositions();
  }, [agentKey]);

  // Rows fetched for a dialer run, kept so a ringing leg can be matched back to its debtor
  // even when it is not on the page being shown.
  const [dialTargetRows, setDialTargetRows] = useState<QueueDebtor[]>([]);

  // Portfolio mode/name are properties of the portfolio, set by the manager at upload time.
  // An agent's queue can span multiple portfolios; show the primary (first) one they're
  // currently working, falling back to the platform default when nothing is assigned yet.
  const primaryPortfolioId =
    queueRows[0]?.portfolioId ??
    (activePortfolioFilter !== "all" ? activePortfolioFilter : portfolioOptions[0]?.id);
  const primaryPortfolio = primaryPortfolioId
    ? portfolioMeta.find((p) => p.id === primaryPortfolioId)
    : undefined;
  const dialerSettings = primaryPortfolio?.settings ?? DEFAULT_PORTFOLIO_SETTINGS;
  const portfolioMode: CallMode = dialerSettings.callMode;
  const portfolioName = primaryPortfolio?.name ?? "No portfolio assigned";

  // Seed loggedOutcomes from persisted dispositions
  const outcomesFor = (id: string | string[]) => {
    const persisted = Array.isArray(id) ? getAgentsDispositions(id) : getAgentDispositions(id);
    const map: Record<string, { outcome: CallOutcome; time: string; reason?: string }> = {};
    persisted.forEach((d) => {
      const t = new Date(d.time);
      map[d.debtorId] = {
        outcome: d.outcome as CallOutcome,
        time: `${t.getHours()}:${String(t.getMinutes()).padStart(2, "0")}`,
        reason: d.reason || undefined,
      };
    });
    return map;
  };
  const [loggedOutcomes, setLoggedOutcomes] = useState<
    Record<string, { outcome: CallOutcome; time: string; reason?: string }>
  >(() => outcomesFor(agentId));
  // Re-seed when switching who's being viewed (Agent Live View swaps agentId on the same
  // mounted instance, not a remount) — without this, switching agents left the previous
  // agent's outcome badges showing until a call was logged for the new one.
  useEffect(() => {
    setLoggedOutcomes(outcomesFor(agentId));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentKey]);

  // Recomputed whenever a call is logged (loggedOutcomes changes right after saveDisposition).
  const allPtpFollowups = useMemo(
    () => (isCombined ? getTeamPtpFollowups(agentId) : getPtpFollowups(agentId)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [agentKey, loggedOutcomes],
  );
  // The tracker and the "PTPs due today" bar follow the portfolio picked above the queue.
  const ptpFollowups = useMemo(
    () => ptpFollowupsInPortfolio(allPtpFollowups, activePortfolioFilter),
    [allPtpFollowups, activePortfolioFilter],
  );

  // Predictive dialer driven by the real engine + simulated provider (src/lib/dialer).
  // Legs progress through the actual call state machine; mode: "server" later moves it
  // server-side for true background dialing with no change here.
  const dialer = useDialerRun();
  // Which floating board to show while the dialer is running: Predictive opens several lines
  // at once (DialingBoard); Productive works one debtor at a time in list order
  // (ProductiveDialBoard). Both share the same useDialerRun instance/legs — this only tracks
  // which button started the current run so the right board renders.
  const [activeDialMode, setActiveDialMode] = useState<"predictive" | "productive" | null>(null);
  // Which dial button is still getting ready (loading the queue, waiting for the phone, placing
  // the first calls — 10+ s). Shown as a spinner; a click meanwhile only says "please wait".
  // The ref answers at once, before React re-renders (2026-11-21: repeated clicks started five
  // Productive Dial runs on one agent).
  const [dialStarting, setDialStarting] = useState<"predictive" | "progressive" | null>(null);
  const dialStartingRef = useRef<"predictive" | "progressive" | null>(null);
  const beginDialStart = (which: "predictive" | "progressive"): boolean => {
    if (dialStartingRef.current) {
      toast.info("Please wait — the dialer is starting…");
      return false;
    }
    dialStartingRef.current = which;
    setDialStarting(which);
    return true;
  };
  const endDialStart = () => {
    dialStartingRef.current = null;
    setDialStarting(null);
  };

  // Productive Dial's start (dialerMode "predictive" internally). Runs under beginDialStart, so
  // the button shows "Starting…" until the first calls are placed.
  async function startProductiveDial() {
    // 4b — dial the currently filtered queue, not the whole book. Fetched now,
    // in full, since only one page is held for display.
    const target = await fetchQueueTargets();
    setDialTargetRows(target);
    const activeFilter = FILTERS.find((f) => f.key === queueFilter);
    // On your own queue the run is YOURS alone: only your number/extension. The pool used to be
    // everyone this browser can see — the server keeps only an agent's own, but a manager may
    // dial for anyone, so a manager's Productive Dial on their own accounts put the whole team
    // into the queue and rang borrowers for agents who weren't dialling (2026-11-25).
    // Never the pool for a manager on an agent's queue either, even with no number of their own.
    const agentNumbers = user?.agentPhone
      ? [user.agentPhone]
      : isSelf
        ? await fetchDialerAgentNumbers()
        : [];
    if (!agentNumbers.length) {
      toast.error(
        "No calling number or extension is set for you — ask an admin to set one before dialing.",
      );
      return;
    }
    setActiveDialMode("predictive");
    // Rounds (dial-rounds.ts): borrowers already rung in this round are skipped; once everyone
    // has been rung, the agent may start the next round, which rings them all again.
    const today = todayIstKey();
    const roundKey = roundStorageKey(agentKey, activePortfolioFilter);
    const readRound = () => {
      try {
        return currentRound(JSON.parse(localStorage.getItem(roundKey) ?? "null"), today);
      } catch {
        return null;
      }
    };
    // A whole-team list mixes portfolios, each with its own lines per agent.
    const runSettings = isCombined
      ? settingsForMixedRun(
          dialerSettings,
          [...new Set(target.map((d) => d.portfolioId))].map(
            (id) => portfolioMeta.find((p) => p.id === id)?.settings ?? DEFAULT_PORTFOLIO_SETTINGS,
          ),
        )
      : dialerSettings;
    let round = readRound();
    const startWith = (r: DialRound | null) =>
      dialer.start({
        // This button is Productive Dial whatever mode the portfolio was saved with.
        settings: { ...runSettings, dialerMode: "predictive" },
        targets: target.map((d) => ({
          id: d.id,
          name: d.name,
          phone: d.phone,
          portfolioId: d.portfolioId,
          aiScore: d.aiScore,
        })),
        agentNumbers,
        callerId: manualDialCallerId,
        roundSince: r?.since,
      });
    try {
      try {
        await startWith(round);
      } catch (e) {
        if (!isRoundDone(e)) throw e;
        const n = round?.n ?? 1;
        const ok = window.confirm(
          `Everyone in this list has been called in round ${n} today.\n\nStart round ${n + 1}? Productive Dial will call them all again from the top.`,
        );
        if (!ok) {
          setActiveDialMode(null);
          return;
        }
        round = nextRound(round, today, new Date().toISOString());
        localStorage.setItem(roundKey, JSON.stringify(round));
        await startWith(round);
      }
    } catch (e) {
      setActiveDialMode(null);
      toast.error(errorText(e, "Failed to start the dialer"));
      return;
    }
    const roundNo = round?.n ?? 1;
    toast.success(
      `Productive Dial round ${roundNo} started on the ${activeFilter && queueFilter !== "all" ? `"${activeFilter.label}"` : "full"} queue. Borrowers already called in this round are left out.`,
    );
    // No demo "AI Bot transfer" here any more (removed 2026-11-21): 6 s after Start it opened a
    // fake call screen for a borrower from the list, and while that screen was open the real
    // answered call's screen couldn't open (joinLiveLeg waits for a free screen).
  }

  // Ordered list dialed by the current Productive run, captured at start so the board can show
  // fixed list-position progress (done / current / upcoming) rather than just the live legs.
  const [productiveTargets, setProductiveTargets] = useState<DialTarget[]>([]);
  // Caller ID the dialer runs present to the debtor — must be a DID/ExoPhone on the account,
  // never a personal number. Fixed to the first configured DID now that the manual-dial form
  // (which used to own the picker) has moved to ManualDialDock; the dialer boards below still
  // need a caller ID to run with.
  const manualDialCallerId = TELEPHONY_CALLER_IDS[0] ?? "";
  const [retainedOpen, setRetainedOpen] = useState(false);
  const [predictiveNotif, setPredictiveNotif] = useState<string | null>(null);
  const [ptpBannerDismissed, setPtpBannerDismissed] = useState(false);
  // A call the AI has connected and is handing to the agent WHILE they're already on another call
  const [incomingTransfer, setIncomingTransfer] = useState<{
    debtor: QueueDebtor;
    from: string;
  } | null>(null);
  // Debtor profile sheet
  const [profileDebtor, setProfileDebtor] = useState<QueueDebtor | null>(null);

  // Productive dialing screen-pop: open the debtor's full profile the moment their number
  // starts ringing, same convention as a call-center "screen pop." Only pops once per debtor
  // (tracked via the ref) so it doesn't fight an agent who closes the sheet mid-ring — it pops
  // again only when Productive moves on to a genuinely different debtor.
  const poppedProductiveDebtorRef = useRef<string | null>(null);
  useEffect(() => {
    if (activeDialMode !== "productive") {
      poppedProductiveDebtorRef.current = null;
      return;
    }
    const ringingLeg = dialer.legs.find((lc) => !lc.incoming && lc.status === "ringing");
    if (!ringingLeg || poppedProductiveDebtorRef.current === ringingLeg.loanId) return;
    const debtor = findQueueDebtor(ringingLeg.loanId);
    if (!debtor) return;
    poppedProductiveDebtorRef.current = ringingLeg.loanId;
    setProfileDebtor(debtor);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDialMode, dialer.legs, queueRows, dialTargetRows]);

  // Escalation modal
  const [escalationCall, setEscalationCall] = useState<{
    debtor: QueueDebtor;
    notes: string;
  } | null>(null);

  // (loggedOutcomes is initialized above from persisted store)

  // Active call state — lives in CallSessionProvider (mounted above the dashboard's <Outlet/>)
  // so it survives navigating away from this page, letting the minimized call bar keep showing.
  const { activeCall, setActiveCall, disposition, setDisposition } = useCallSession();
  // Single-call mode: use "server" to place real calls through the telephony provider (not simulator)
  const singleCall = useSingleCall(setActiveCall, { mode: "server" });
  // Keep a ref to the live active call so async dialer callbacks can read the latest value
  const activeCallRef = useRef<ActiveCall | null>(null);
  useEffect(() => {
    activeCallRef.current = activeCall;
  }, [activeCall]);

  // Presence (the status interval) is kept by the agent/manager LAYOUT now, on every page
  // (usePresenceHeartbeat, 2026-11-25). This page used to open "available" on arrival and close
  // it on leaving: a signed-in agent on another page showed as Offline, and coming back here
  // reset a break to Available.

  const startCall = (
    debtor: QueueDebtor,
    opts?: {
      instant?: boolean;
      agentPhone?: string;
      callerId?: string;
      /** Defaults to "single" — an ordinary one-at-a-time click-to-call, which is what every
       * queue row, the PTP tracker and a transfer all are. The boards and the Manual Dial
       * dock pass their own. */
      dialMode?: DialMode;
    },
  ) => {
    singleCall.reset(); // clear any prior in-flight sim/timer
    setActiveCall({
      debtor,
      dialMode: opts?.dialMode ?? "single",
      // Start of the ring, so ring time can be measured rather than estimated. A transfer
      // (`instant`) is already connected, so its ring time is zero, not unknown.
      dialStartedAt: new Date().toISOString(),
      phase: opts?.instant ? "connected" : "ringing",
      view: "panel",
      elapsed: 0,
    });
    setDisposition({
      outcome: "",
      reason: "",
      ptpAmount: "",
      ptpDate: "",
      ptpTime: "",
      callbackDate: "",
      callbackTime: "",
      paidAmount: "",
      paidRef: "",
      paidDate: "",
      disputeReason: "",
      settlementAmount: "",
      settlementDate: "",
      settlementWaiver: "",
      escalate: false,
      doNotCall: false,
      notes: "",
      followUpDate: "",
      attachLoanId: "",
    });
    // A transferred call is already live on the AI side — connect instantly; a fresh dial rings
    // first, then connects when the (simulated) provider reports the debtor answered.
    if (!opts?.instant)
      singleCall.dial(debtor, { agentPhone: opts?.agentPhone, callerId: opts?.callerId });
  };

  // Progressive Dial: one borrower at a time through this same startCall, so the call screen,
  // auto-answer and disposition are the ones every single call uses (see dialer/progressive.ts).
  const progressive = useProgressiveDial({
    activeCall,
    startCall: (d) => startCall(d, { dialMode: "sequential" }),
    // Kept per signed-in user in this tab, so leaving Call Queue (e.g. a manager going to use
    // Manual Dial) or a reload brings the run back paused at the same place.
    // One per queue: a manager's run on an agent's queue comes back on that agent's queue.
    storageKey:
      canRunDialer && !aiMode
        ? `samvadx:progressive:${actingAgentId}${isSelf ? "" : `:${agentKey}`}`
        : null,
    loadTargets: (ids) => fetchAllDebtorRows({ ...baseQuery, extraHead: false, ids }),
    calledElsewhere: async (debtorId) =>
      isCalledElsewhere({ data: { accessToken: await getProgressiveToken(), debtorId } }),
    onLeftOut: (d) =>
      toast.info(`Skipped ${d.name} — a teammate is calling them or just did.`, {
        id: "progressive-left-out",
      }),
  });

  // The page holding the "Viewing" picker keeps it still while a dialer runs here.
  const dialerActive = dialer.running || progressive.active || dialStarting !== null;
  const onDialerActiveRef = useRef(onDialerActive);
  onDialerActiveRef.current = onDialerActive;
  useEffect(() => {
    onDialerActiveRef.current?.(dialerActive);
  }, [dialerActive]);

  // Passes the call's own provider id: a call dialled from the Manual Dial dock (or one still
  // being polled from an earlier visit to this page) was placed by another hook instance, so
  // this one has no leg of its own to drop.
  const endCall = (source = "end_button") =>
    singleCall.hangup(activeCallRef.current?.providerCallId, source);

  // Productive Dial's "Waiting for you" actions — shown in the dialer box AND across the top of
  // the call screen, which covers that box (2026-11-25).
  const waitingActions: WaitingActions = {
    // Ends this call; the calling service then puts the longest-waiting borrower through.
    onTakeNow:
      activeCall && activeCall.phase !== "ended"
        ? () => {
            toast("Ending this call — the next waiting borrower will be put through to you.");
            endCall("take_now");
          }
        : undefined,
    loadTeammates: async () => {
      const srv = await import("@/lib/telephony/server");
      return srv.listQueueTeammates({
        data: { accessToken: await getProgressiveToken(), runId: dialer.runId },
      });
    },
    sendToTeammate: async (agentId: string) => {
      const srv = await import("@/lib/telephony/server");
      try {
        const res = await srv.sendWaitingToTeammate({
          data: { accessToken: await getProgressiveToken(), runId: dialer.runId, agentId },
        });
        toast.success(
          `${res.name} (ext ${res.extension}) will now get borrowers waiting in your queue — their phone rings next.`,
        );
      } catch (e) {
        toast.error(errorText(e, "Couldn't send to that teammate"));
      }
    },
  };

  // Records a number the agent just learned (e.g. from the debtor or a family member) against
  // the debtor being called, and reflects it on the in-progress call's snapshot immediately —
  // `activeCall.debtor` is a point-in-time copy, not reactively bound to the portfolio store,
  // so without this the newly added number wouldn't show up until the call was re-opened.
  const handleAddPhone = async (phone: string) => {
    const current = activeCallRef.current;
    if (!current) return;
    try {
      await addDebtorPhone(current.debtor.id, phone);
      setActiveCall((c) =>
        c
          ? { ...c, debtor: { ...c.debtor, altPhones: [...(c.debtor.altPhones ?? []), phone] } }
          : c,
      );
      toast.success("Number added");
    } catch (e) {
      toast.error(errorText(e, "Failed to add number"));
      throw e; // let the input keep what was typed instead of clearing on failure
    }
  };

  // Places a fresh call to a specific number for the debtor already on screen (their primary
  // or one of their alt numbers) — e.g. after the primary number goes unanswered.
  const handleCallNumber = (phone: string) => {
    const current = activeCallRef.current;
    if (!current) return;
    startCall({ ...current.debtor, phone });
  };

  // AI has a live debtor to hand over. If the agent is free, connect them straight away.
  // If they're already on a connected call, surface a Take / Forward notification instead.
  // Take the transferred call — replaces whatever the agent is on (mock behaviour)
  const takeTransfer = () => {
    if (!incomingTransfer) return;
    startCall(incomingTransfer.debtor, { instant: true });
    toast.success(`Connected to ${incomingTransfer.debtor.name}`);
    setIncomingTransfer(null);
  };
  const forwardTransfer = () => {
    if (!incomingTransfer) return;
    // Says "declined", not "redirected to next available agent". Nothing is redirected: there
    // is no provider-side transfer (see PROVIDER_CALL_CONTROL in active-call.tsx), and the
    // dialer has no queue to hand a leg back to. Dismissing the offer is all this does.
    toast(`Declined — ${incomingTransfer.debtor.name} was not connected to you`);
    setIncomingTransfer(null);
  };

  // Build a human-readable note that is always saved against the debtor, whatever the outcome.
  const buildAutoNote = (d: DispositionForm): string => {
    const amt = d.ptpAmount ? formatINR(parseFloat(d.ptpAmount)) : "";
    switch (d.outcome) {
      case "promised":
        return `PTP for ${amt || "amount TBD"} on ${d.ptpDate || "date TBD"}`;
      case "callback":
        return `Callback scheduled for ${d.callbackDate || "date TBD"}${d.callbackTime ? ` at ${d.callbackTime}` : ""}`;
      case "paid":
        return `Paid ${d.paidAmount ? formatINR(parseFloat(d.paidAmount)) : ""}${d.paidDate ? ` on ${d.paidDate}` : ""}${d.paidRef ? ` (Ref ${d.paidRef})` : ""}`.trim();
      case "partial_paid": {
        const paid = d.paidAmount ? formatINR(parseFloat(d.paidAmount)) : "";
        const ref = d.paidRef ? ` (Ref ${d.paidRef})` : "";
        const balance = d.ptpDate ? ` · balance${amt ? ` ${amt}` : ""} due ${d.ptpDate}` : "";
        return `Partially paid ${paid}${d.paidDate ? ` on ${d.paidDate}` : ""}${ref}${balance}`.trim();
      }
      case "settlement":
        return `Settlement ${d.settlementAmount ? formatINR(parseFloat(d.settlementAmount)) : ""}${d.settlementDate ? ` on ${d.settlementDate}` : ""}${d.settlementWaiver ? ` · ${d.settlementWaiver}% waiver` : ""}`.trim();
      case "refused":
        return `Refused to pay${d.disputeReason ? `: ${d.disputeReason}` : ""}`;
      case "dispute":
        return `Dispute raised${d.disputeReason ? `: ${d.disputeReason}` : ""}`;
      case "no_answer":
        return "No answer";
      case "voicemail":
        return "Voicemail left";
      default:
        return "Call logged";
    }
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
    if (disposition.escalate && activeCall) {
      setEscalationCall({ debtor: activeCall.debtor, notes: disposition.notes });
    }
    if (activeCall) {
      const debtor = activeCall.debtor;
      const now = new Date();

      // 4a — every disposition is stored as text; auto-note (+ picked reason) is prepended to
      // any typed note, so the reason shows up in Activity History even though it's also its
      // own field on the record.
      const autoNote = [buildAutoNote(disposition), disposition.reason].filter(Boolean).join(" — ");
      const combinedNotes = [autoNote, disposition.notes.trim()].filter(Boolean).join(" — ");

      // Persist to disposition store
      // Retro-attach: an unmapped manual call can name its account at disposition time. When
      // it resolves, the log is written against the REAL debtor row — which is what puts the
      // call (and its notes) on that account's history instead of nowhere. Ignored when it
      // doesn't match, and irrelevant for any call that already has a debtor behind it.
      const attached = findDebtorByLoanReference(disposition.attachLoanId);
      const attachTo = attached && !isUuid(debtor.id) ? attached : null;

      const record: DispositionRecord = {
        id: crypto.randomUUID(),
        debtorId: attachTo ? attachTo.debtor.id : debtor.id,
        debtorName: attachTo ? attachTo.debtor.name : debtor.name,
        phone: debtor.phone,
        // The caller, not the queue's owner — see the identity note on CallQueueContent.
        agentId: actingAgentId,
        agentName: actingAgentName,
        portfolioName: attachTo ? attachTo.portfolio.name : debtor.portfolio,
        outcome: disposition.outcome as StoredOutcome,
        reason: disposition.reason || undefined,
        notes: combinedNotes,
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
        // Present only if the provider published a recording before the agent dispositioned.
        // Some providers publish these asynchronously, so this is often still empty here and
        // has to be backfilled later once the provider makes it available.
        dialMode: activeCall?.dialMode ?? "single",
        // Measured, not estimated. Undefined rather than 0 when the moments were not
        // captured — a call whose ring time is unknown must not be reported as instant.
        ringSeconds: secondsBetween(activeCall?.dialStartedAt, activeCall?.answeredAt),
        wrapSeconds: secondsBetween(activeCall?.endedAt, now.toISOString()),
        recordingUrl: activeCall?.recordingUrl,
        // Lets the recording be attached later, once the provider publishes it.
        doNotCall: disposition.doNotCall,
        providerCallId: activeCall?.providerCallId,
        time: now.toISOString(),
      };
      const savedAs =
        OUTCOME_META[record.outcome as keyof typeof OUTCOME_META]?.label ?? record.outcome;
      void saveDispositionKeepingIt(record, () => {
        toast.success(`Call logged — ${savedAs}`);
      });

      // Record outcome so queue row shows a confirmation badge
      const timeStr = `${now.getHours()}:${String(now.getMinutes()).padStart(2, "0")}`;
      setLoggedOutcomes((prev) => ({
        ...prev,
        [debtor.id]: {
          outcome: disposition.outcome as CallOutcome,
          time: timeStr,
          reason: disposition.reason || undefined,
        },
      }));
    }
    // Before clearing the call: tells a Progressive Dial session this call is done, so it moves
    // on rather than pausing as if the call had closed without one.
    if (activeCall) progressive.dispositioned(activeCall.debtor.id);
    singleCall.reset();
    setActiveCall(null);
  };

  // PTP / callback reminders are shown app-wide by <CallbackReminders> (dashboard.tsx), at the
  // reminder's time — not here on page load (2026-12-01).

  // Every count on this page comes from the database's facet counts over the whole queue
  // (narrowed to the selected portfolio here), not from rows held in the browser.
  const queueTotals = sumFacets(facets, inPortfolio);
  const statusCount = (st: QueueDebtor["queueStatus"]) =>
    sumFacets(facets, (g) => inPortfolio(g) && g.queue_status === st).n;
  const filterCounts = {
    all: queueTotals.n,
    retained: sumFacets(facets, (g) => inPortfolio(g) && !!g.retained).n,
    callback: statusCount("callback"),
    ptp: statusCount("ptp"),
    settlement: statusCount("settlement"),
    no_answer: statusCount("no_answer"),
    fresh: statusCount("fresh"),
    paid: statusCount("paid"),
    refused: statusCount("refused"),
    dispute: statusCount("dispute"),
    wrong_number: statusCount("wrong_number"),
    deceased: statusCount("deceased"),
    escalated: statusCount("escalated"),
  };
  const bucketCounts = countBy(facets, "bucket", inPortfolio);
  const ownOutcomeCounts = countBy(facets, "own_outcome", inPortfolio);
  const ownReasonCount = (code: string, reason: string) =>
    sumFacets(facets, (g) => inPortfolio(g) && g.own_outcome === code && g.own_reason === reason).n;

  // "Remaining" = accounts in the queue not yet worked TODAY (debtors.last_contacted_at, judged
  // by the IST day in the database) — so the count rolls over at midnight IST.
  const remainingToday = queueTotals.n - queueTotals.contactedToday;

  // The whole filtered queue (or, with nothing matching, the whole queue) — fetched only when
  // an action needs every row: starting the dialer, CSV export. Never rendered.
  const fetchQueueTargets = async (): Promise<QueueDebtor[]> => {
    const filtered = await fetchAllDebtorRows(queueQuery);
    if (filtered.length) return filtered;
    return fetchAllDebtorRows({ ...baseQuery, portfolioId: queueQuery.portfolioId });
  };

  /** AI Queue: the ticked accounts, else everything the filters show, in the order shown. */
  const startAi = async () => {
    if (!aiQueue || !aiPortfolio) return;
    setAiStarting(true);
    try {
      const ids = picked.size
        ? [...picked]
        : (await fetchAllDebtorRows(queueQuery)).map((d) => d.id);
      const free = ids.filter((id) => !aiQueue.stateOf(id));
      const now = free.slice(0, AI_QUEUE_MAX);
      if (!now.length) {
        toast(ids.length ? "These accounts are already waiting for the AI." : "No accounts here.");
        return;
      }
      const kind = aiPortfolio.isTest ? "test" : "REAL";
      const rest = free.length > now.length ? ` (the first ${now.length} of ${free.length})` : "";
      if (
        !window.confirm(
          `The AI will call ${now.length} ${kind} ${now.length === 1 ? "account" : "accounts"}${rest}, one after another, between 8 am and 8 pm. That takes ${aiQueueDuration(now.length)}: whatever is left at 8 pm carries on from 8 am the next day, until you press Stop.\n\nPortfolio: ${aiPortfolio.name}. Start?`,
        )
      )
        return;
      await aiQueue.add(now);
      setPicked(new Set());
    } catch (e) {
      toast.error(errorText(e, "Could not start the AI calls"));
    } finally {
      setAiStarting(false);
    }
  };
  /** AI Queue: the same accounts, called on chosen days and hours instead of now. */
  const [toSchedule, setToSchedule] = useState<string[] | null>(null);
  const openSchedule = async () => {
    setAiStarting(true);
    try {
      const ids = picked.size
        ? [...picked]
        : (await fetchAllDebtorRows(queueQuery)).map((d) => d.id);
      if (!ids.length) toast("No accounts here.");
      else if (ids.length > AI_QUEUE_MAX)
        toast.error(
          `A campaign can have at most ${AI_QUEUE_MAX} accounts, and ${ids.length} are shown. Narrow the filters first.`,
        );
      else setToSchedule(ids);
    } catch (e) {
      toast.error(errorText(e, "Could not read these accounts"));
    } finally {
      setAiStarting(false);
    }
  };
  const pageIds = queueRows.map((d) => d.id);

  // Retained accounts for the collapsible panel — fetched only while it is open.
  const retainedList = useDebtorList(
    retainedOpen
      ? { ...baseQuery, extraHead: false, portfolioId: queueQuery.portfolioId, retained: true }
      : null,
    0,
  );
  // The PTP tracker shows each follow-up's Loan ID; fetch just those debtors.
  const ptpDebtorIds = useMemo(
    () => [...new Set(ptpFollowups.map((p) => p.debtorId).filter(Boolean))].slice(0, 100),
    [ptpFollowups],
  );
  const ptpList = useDebtorList(
    ptpDebtorIds.length ? { ...baseQuery, extraHead: false, ids: ptpDebtorIds } : null,
    0,
  );
  /** A debtor on screen or in the current dialer run, by id. */
  const findQueueDebtor = (id: string): QueueDebtor | undefined =>
    queueRows.find((d) => d.id === id) ??
    dialTargetRows.find((d) => d.id === id) ??
    ptpList.rows.find((d) => d.id === id);

  // A dialer line that is already live: open its call screen (account, notes, disposition) and
  // join it — never dial the borrower again. Its provider id lets End and the disposition reach
  // that same call.
  const joinLiveLeg = (lc: LiveCallEntry): boolean => {
    const debtor = findQueueDebtor(lc.loanId);
    if (!debtor) return false;
    startCall(debtor, {
      instant: true,
      dialMode: activeDialMode ? dialModeFromDialerMode(activeDialMode) : "multi_line",
    });
    setActiveCall((c) => (c ? { ...c, providerCallId: lc.providerCallId } : c));
    return true;
  };

  // Wrap-up (2026-11-25): from a Productive Dial call ending until its disposition is saved (or
  // the screen closes), this agent is paused in the calling service and rung for nobody. Before,
  // the service counted the agent free the moment the call ended and put the next waiting
  // borrower through over the open disposition form. The server ends a wrap-up by itself after
  // 5 minutes, e.g. if this page closes mid-form.
  const wrapUpKey =
    canRunDialer &&
    activeCall &&
    activeCall.dialMode === "multi_line" &&
    activeCall.phase === "ended"
      ? (activeCall.providerCallId ?? activeCall.debtor.id)
      : null;
  // Sent strictly in order, so an "end" for one call can't land after the "start" for the next.
  const wrapUpChain = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    if (!wrapUpKey) return;
    const send = (wrapping: boolean) => {
      wrapUpChain.current = wrapUpChain.current.then(async () => {
        try {
          await setWrapUp({ data: { accessToken: await getProgressiveToken(), wrapping } });
        } catch (e) {
          console.warn("[wrap-up]", e);
        }
      });
    };
    send(true);
    return () => send(false);
  }, [wrapUpKey]);

  // Productive Dial (2026-11-18): many lines ring at once; the one that connects must come up on
  // the agent's screen by itself. Until now it only showed as a row in the Live Calls box, and
  // its "Take" button dialled the borrower a second time. Only on the agent's own queue (a
  // manager watching a team's lines isn't the one on the call), one line at a time.
  const joinedLegs = useRef(new Set<string>());
  useEffect(() => {
    if (!dialer.running) {
      joinedLegs.current.clear();
      return;
    }
    if (!canRunDialer || activeDialMode === "productive") return;
    if (activeCall && activeCall.phase !== "ended") return;
    // Only a call the calling service put through to THIS agent's phone: a borrower it gave a
    // teammate ("Send to a teammate") is theirs to open, not ours.
    const mine = getPhoneExtension();
    const lc = dialer.legs.find(
      (l) =>
        l.status === "connected" &&
        !joinedLegs.current.has(l.id) &&
        (!l.agentHandle || !mine || l.agentHandle === mine),
    );
    if (!lc) return;
    joinedLegs.current.add(lc.id);
    if (joinLiveLeg(lc)) toast.success(`Connected to ${lc.debtor}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dialer.running, dialer.legs, activeCall?.phase, canRunDialer, activeDialMode]);

  // Every raw CSV column the upload didn't map to a named field — debtorFromRow() carries the
  // bag on `_uploadedExtra`. Rendered as extra columns after Reason so scrolling the
  // (non-sticky) middle of the row surfaces most of the uploaded file. Accumulated across the
  // pages seen (reset when whose queue it is changes) so the column set doesn't jump around as
  // filters/search/pages change.
  //
  // Capped — some portfolios carry 150+ unmapped columns, which used to render literally, and
  // one (165 columns) blew the table out to ~32,900px wide. Confirmed live (screen recording)
  // that a table that wide makes Chromium "ghost" far-off-screen cell content through the
  // sticky Debtor/Actions columns during horizontal scroll — a real compositor bug, not just a
  // usability problem, and will-change:transform on the sticky cells did not fix it. 25 columns
  // keeps the table in a width range with no observed ghosting.
  const MAX_EXTRA_COLUMNS = 25;
  const queueScrollRef = useRef<HTMLDivElement>(null);
  const [extraColumns, setExtraColumns] = useState<string[]>([]);
  useEffect(() => setExtraColumns([]), [agentKey]);
  useEffect(() => {
    setExtraColumns((prev) => {
      if (prev.length >= MAX_EXTRA_COLUMNS) return prev;
      const seen = new Set(prev);
      const cols = [...prev];
      for (const d of queueRows) {
        const extra = (d as QueueDebtor & { _uploadedExtra?: Record<string, string> })
          ._uploadedExtra;
        if (!extra) continue;
        for (const key of Object.keys(extra)) {
          if (cols.length >= MAX_EXTRA_COLUMNS) break;
          if (!seen.has(key)) {
            seen.add(key);
            cols.push(key);
          }
        }
      }
      return cols.length === prev.length ? prev : cols;
    });
  }, [queueRows]);

  // Narrower than QueueFilter — only the statuses filterCounts actually computes from real
  // queueStatus data. switch_off/nc exist in QueueFilter for URL back-compat but were
  // never wired to real counts or filtering, so they're not offered as pills here.
  const FILTERS: { key: Extract<QueueFilter, keyof typeof filterCounts>; label: string }[] = [
    { key: "all", label: "All" },
    { key: "retained", label: "Retained" },
    { key: "callback", label: "Callback" },
    { key: "ptp", label: "PTP" },
    { key: "settlement", label: "Settlement" },
    { key: "no_answer", label: "No Answer" },
    { key: "fresh", label: "Fresh" },
    { key: "paid", label: "Paid" },
    { key: "refused", label: "Refused" },
    { key: "dispute", label: "Dispute" },
    { key: "wrong_number", label: "Wrong Number" },
    { key: "deceased", label: "Deceased" },
    { key: "escalated", label: "Escalated" },
  ];

  return (
    <div className="space-y-8">
      {/* ── Header ── */}
      {!aiMode && (
        <div className="animate-in fade-in slide-in-from-top-4 duration-500 space-y-3">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div>
              <h1 className="text-2xl font-semibold tracking-tight text-foreground">Call Queue</h1>
              <p className="text-sm text-muted-foreground">Live queue · {formatISTDate()}</p>
            </div>

            {/* Agent availability status widget */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setStatusOpen((o) => !o)}
                className="flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-1.5 text-xs transition-all hover:border-foreground/30"
              >
                <span className={cn("h-2 w-2 rounded-full flex-shrink-0", statusMeta.dot)} />
                <span className={cn("font-medium", statusMeta.txt)}>{statusMeta.label}</span>
                <ChevronDown className="h-3 w-3 text-muted-foreground ml-0.5" />
              </button>
              {statusOpen && (
                <div className="absolute right-0 top-full mt-1 z-50 w-40 rounded-lg border border-border bg-card shadow-lg py-1">
                  {(
                    Object.entries(STATUS_META) as [
                      AgentStatus,
                      (typeof STATUS_META)[AgentStatus],
                    ][]
                  ).map(([key, s]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => {
                        setStatus(key);
                        setStatusOpen(false);
                        // Persisted now, not just held in React state. This picker has existed
                        // since the beginning and was never saved, which is why break and idle
                        // time had to be invented — see agent-presence-store.ts. Only for the
                        // agent's own queue: a manager viewing someone else's must not stamp
                        // presence under their name.
                        if (isSelf) void setAgentStatus(key);
                      }}
                      className={cn(
                        "w-full flex items-center gap-2 px-3 py-1.5 text-xs transition-colors hover:bg-muted/50",
                        status === key ? "bg-muted/30" : "",
                      )}
                    >
                      <span className={cn("h-2 w-2 rounded-full flex-shrink-0", s.dot)} />
                      <span className={cn("font-medium", s.txt)}>{s.label}</span>
                      {status === key && (
                        <span className="ml-auto text-[10px] text-muted-foreground">●</span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* ── Mode status bar ── */}
          <DialerModeBar
            portfolioMode={portfolioMode}
            portfolioName={isCombined ? "Combined team view — multiple portfolios" : portfolioName}
            dialerRunning={dialer.running}
          />
        </div>
      )}
      {aiMode && <AiProgress pill={aiPill} onPill={setAiPill} />}

      {/* ── Portfolio switcher — first thing on the page, above every KPI card. Only shown when
          there is more than one open portfolio to choose between. ── */}
      {portfolioOptions.length > 1 && (
        <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Portfolio">
          <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Portfolio
          </span>
          {[{ id: "all", name: "All portfolios", count: fullQueueCount }, ...portfolioOptions].map(
            (o) => (
              <button
                key={o.id}
                type="button"
                role="tab"
                aria-selected={activePortfolioFilter === o.id}
                onClick={() => setPortfolioFilter(o.id)}
                className={cn(
                  "inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-sm font-semibold transition-colors",
                  activePortfolioFilter === o.id
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-background text-foreground hover:bg-muted",
                )}
              >
                {o.name}
                <span
                  className={cn(
                    "rounded-full px-1.5 text-xs tabular-nums",
                    activePortfolioFilter === o.id ? "bg-primary-foreground/20" : "bg-muted",
                  )}
                >
                  {o.count}
                </span>
              </button>
            ),
          )}
        </div>
      )}

      {/* ── Priority PTP reminder — PTPs due today, impossible to miss without dismissing ── */}
      {!aiMode && !ptpBannerDismissed && ptpFollowups.some((p) => p.daysLeft === 0) && (
        <div className="animate-in slide-in-from-top-2 duration-300 flex items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/8 px-4 py-2.5 text-sm text-destructive font-medium">
          <Bell className="h-4 w-4 flex-shrink-0 animate-pulse" />
          <span>
            {ptpFollowups.filter((p) => p.daysLeft === 0).length} PTP
            {ptpFollowups.filter((p) => p.daysLeft === 0).length === 1 ? "" : "s"} due today —{" "}
            {formatINR(
              ptpFollowups.filter((p) => p.daysLeft === 0).reduce((s, p) => s + p.ptpAmount, 0),
            )}{" "}
            total. Don't miss these.
          </span>
          <button
            type="button"
            onClick={() =>
              document
                .getElementById("ptp-follow-up-tracker")
                ?.scrollIntoView({ behavior: "smooth", block: "start" })
            }
            className="text-destructive/80 hover:text-destructive underline underline-offset-2 text-xs flex-shrink-0"
          >
            View
          </button>
          <button
            type="button"
            onClick={() => setPtpBannerDismissed(true)}
            className="text-destructive/60 hover:text-destructive flex-shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* ── Predictive notification banner ── */}
      {predictiveNotif && (
        <div className="animate-in slide-in-from-top-2 duration-300 flex items-center gap-3 rounded-lg border border-success/30 bg-success/8 px-4 py-2.5 text-sm text-success font-medium">
          <Bell className="h-4 w-4 flex-shrink-0 animate-pulse" />
          <span>Productive Dialer: {predictiveNotif}</span>
          <button
            type="button"
            onClick={() => setPredictiveNotif(null)}
            className="ml-auto text-success/60 hover:text-success"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* ── Summary Stats ── */}
      <section className="space-y-3 animate-in fade-in duration-400">
        {/* Overall row */}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[
            {
              label: "Remaining",
              value: remainingToday.toString(),
              sub: "not yet worked today",
              cls: "text-amber-500",
            },
            {
              label: "Total Count",
              value: queueTotals.n.toString(),
              sub: "accounts in queue",
              cls: "text-foreground",
            },
            {
              label: "Total Principal",
              value: formatINR(queueTotals.loan),
              sub: "outstanding principal",
              cls: "text-foreground",
            },
            {
              label: "Total PTP",
              value: formatINR(queueTotals.ptp),
              sub: `${filterCounts.ptp} accounts promised`,
              cls: "text-blue-500",
            },
          ].map((s, i) => (
            <Card
              key={s.label}
              className="animate-in fade-in duration-300"
              style={{ animationDelay: `${i * 40}ms` }}
            >
              <CardContent className="p-4">
                <div className={cn("text-xl font-bold tabular-nums", s.cls)}>{s.value}</div>
                <div className="text-xs font-medium text-foreground mt-0.5">{s.label}</div>
                <div className="text-[11px] text-muted-foreground">{s.sub}</div>
              </CardContent>
            </Card>
          ))}
        </div>

        {/* Productive / Non-Productive toggle + breakdown */}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {/* Productive */}
          <Card
            className={cn(
              "border transition-all cursor-pointer",
              prodFilter === "productive"
                ? "border-success ring-1 ring-success/30"
                : "border-border",
            )}
            onClick={() => setProdFilter((p) => (p === "productive" ? "all" : "productive"))}
          >
            <CardContent className="p-3">
              <div className="flex items-center justify-between mb-2.5">
                <div className="flex items-center gap-2">
                  <span className="h-2.5 w-2.5 rounded-full bg-success animate-pulse" />
                  <span className="text-sm font-semibold text-success">Productive</span>
                  <span className="text-xs text-muted-foreground">(debtor responded)</span>
                </div>
                <span className="text-lg font-bold text-success">
                  {PRODUCTIVE_STATUSES.reduce((n, st) => n + statusCount(st), 0)}
                </span>
              </div>
              <div className="grid grid-cols-4 gap-2">
                {[
                  { label: "Callback", value: filterCounts.callback, cls: "text-amber-500" },
                  { label: "PTP", value: filterCounts.ptp, cls: "text-blue-500" },
                  { label: "Settlement", value: filterCounts.settlement, cls: "text-teal-600" },
                  { label: "Paid", value: filterCounts.paid, cls: "text-success" },
                ].map((s) => (
                  <div
                    key={s.label}
                    className="rounded-lg bg-muted/30 border border-border p-2 text-center"
                  >
                    <div className={cn("text-base font-bold", s.cls)}>{s.value}</div>
                    <div className="text-[10px] text-muted-foreground leading-tight mt-0.5">
                      {s.label}
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>

          {/* Non-Productive */}
          <Card
            className={cn(
              "border transition-all cursor-pointer",
              prodFilter === "non_productive"
                ? "border-destructive ring-1 ring-destructive/30"
                : "border-border",
            )}
            onClick={() =>
              setProdFilter((p) => (p === "non_productive" ? "all" : "non_productive"))
            }
          >
            <CardContent className="p-3">
              <div className="flex items-center justify-between mb-2.5">
                <div className="flex items-center gap-2">
                  <span className="h-2.5 w-2.5 rounded-full bg-muted-foreground" />
                  <span className="text-sm font-semibold text-muted-foreground">
                    Non-Productive
                  </span>
                  <span className="text-xs text-muted-foreground">(no commitment yet)</span>
                </div>
                <span className="text-lg font-bold text-muted-foreground">
                  {NON_PRODUCTIVE_STATUSES.reduce((n, st) => n + statusCount(st), 0)}
                </span>
              </div>
              <div className="grid grid-cols-4 gap-2">
                {[
                  {
                    label: "Fresh (never called)",
                    value: filterCounts.fresh,
                    cls: "text-blue-400",
                  },
                  { label: "No Answer", value: filterCounts.no_answer, cls: "text-destructive" },
                  { label: "Refused", value: filterCounts.refused, cls: "text-rose-600" },
                  { label: "Dispute", value: filterCounts.dispute, cls: "text-purple-600" },
                  {
                    label: "Wrong Number",
                    value: filterCounts.wrong_number,
                    cls: "text-zinc-600",
                  },
                  { label: "Deceased", value: filterCounts.deceased, cls: "text-zinc-700" },
                  {
                    label: "Escalated",
                    value: filterCounts.escalated,
                    cls: "text-orange-500",
                  },
                ].map((s) => (
                  <div
                    key={s.label}
                    className="rounded-lg bg-muted/30 border border-border p-2 text-center"
                  >
                    <div className={cn("text-base font-bold", s.cls)}>{s.value}</div>
                    <div className="text-[10px] text-muted-foreground leading-tight mt-0.5">
                      {s.label}
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </div>
      </section>

      {/* ── PTP Follow-up Tracker ── */}
      <div id="ptp-follow-up-tracker" />
      {!aiMode && (
        <PTPTracker
          onCall={startCall}
          onView={setProfileDebtor}
          queue={ptpList.rows}
          followups={ptpFollowups}
          bucketFilter={bucketFilter}
          search={queueSearch}
        />
      )}

      {/* ── Call Queue ── */}
      <section>
        <div className="flex items-center justify-between mb-3">
          <SectionLabel>{aiMode ? "AI Queue" : "Call Queue"} · Today</SectionLabel>

          {/* Dialer controls — above the queue, not in page header. On the whole-team
              view they show only for a manager who may call. */}
          {aiMode && (
            <div className="flex items-center gap-2">
              {picked.size > 0 && (
                <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>
                  Clear selection
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={aiStarting || !queueList.total}
                onClick={() => void openSchedule()}
                className="gap-1.5 text-sm"
              >
                <CalendarClock className="h-3.5 w-3.5" />
                {picked.size ? `Schedule ${picked.size} selected` : "Schedule"}
              </Button>
              {toSchedule && aiPortfolio && (
                <ScheduleCampaign
                  portfolio={aiPortfolio}
                  accounts={toSchedule}
                  onClose={() => setToSchedule(null)}
                  onSaved={() => {
                    setPicked(new Set());
                    onCampaignSaved?.();
                  }}
                />
              )}
              <Button
                size="sm"
                disabled={aiStarting || !queueList.total}
                onClick={() => void startAi()}
                className="gap-1.5 bg-success text-sm text-success-foreground hover:bg-success/90"
              >
                {aiStarting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Zap className="h-3.5 w-3.5" />
                )}
                {picked.size
                  ? `AI call ${picked.size} selected`
                  : `AI call all ${queueList.total ?? 0} shown`}
              </Button>
            </div>
          )}
          {!aiMode && (!isCombined || canRunDialer) && (
            <div className="flex items-center gap-2">
              {/* Manual Dial moved out of this page entirely — it now lives in the
                always-available ManualDialDock (bottom-left, mounted at the dashboard and
                manager layout level), so an agent can dial from anywhere instead of only
                from here. It also gained a Loan ID field, which binds an off-queue call to
                a real account. See src/components/manual-dial-dock.tsx. */}

              {/* "Productive Dial" button — dialerMode "predictive" internally (kept as-is; only
                the display label changed). Real engine + simulated provider via useDialerRun. */}
              <Button
                size="sm"
                // A borrower who picks up is put through to the phone of whoever runs the dial: on
                // an agent's queue (a manager's Agent Live View) that is the manager.
                disabled={
                  (dialer.running && activeDialMode !== "predictive") ||
                  progressive.active ||
                  (!canRunDialer && !dialer.running)
                }
                title={canRunDialer ? undefined : "Productive Dial works on your own queue"}
                aria-busy={dialStarting === "predictive"}
                onClick={async () => {
                  if (dialStartingRef.current) {
                    beginDialStart("predictive"); // only shows "please wait"
                    return;
                  }
                  if (dialer.running) {
                    dialer.stop();
                    setActiveDialMode(null);
                    return;
                  }
                  if (!beginDialStart("predictive")) return;
                  try {
                    await startProductiveDial();
                  } finally {
                    endDialStart();
                  }
                }}
                className={cn(
                  "gap-1.5 text-sm",
                  dialer.running && activeDialMode === "predictive"
                    ? "bg-destructive text-destructive-foreground hover:bg-destructive/90"
                    : "bg-success text-success-foreground hover:bg-success/90",
                )}
              >
                {dialStarting === "predictive" ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Starting…
                  </>
                ) : dialer.running && activeDialMode === "predictive" ? (
                  <>
                    <Square className="h-3.5 w-3.5" />
                    Stop Dialer
                  </>
                ) : (
                  <>
                    <Zap className="h-3.5 w-3.5" />
                    Productive Dial
                  </>
                )}
              </Button>

              {/* Pause / Resume (2026-11-23): stops ringing new borrowers without ending the run,
                  so Resume carries on from where it was instead of ringing the same people. */}
              {dialer.running && activeDialMode === "predictive" && (
                <Button
                  size="sm"
                  variant="outline"
                  className="gap-1.5 text-sm"
                  onClick={async () => {
                    try {
                      await dialer.setPaused(!dialer.paused);
                      toast(
                        dialer.paused
                          ? "Resumed — the next borrowers in your list will ring."
                          : "Paused — no new borrowers will ring. Calls already ringing can still reach you.",
                      );
                    } catch (e) {
                      toast.error(errorText(e, "Couldn't pause the dialer"));
                    }
                  }}
                >
                  {dialer.paused ? (
                    <>
                      <Play className="h-3.5 w-3.5" />
                      Resume
                    </>
                  ) : (
                    <>
                      <Pause className="h-3.5 w-3.5" />
                      Pause
                    </>
                  )}
                </Button>
              )}

              {/* "Progressive Dial" button — one borrower at a time, in queue order, through the
                ordinary call path (useProgressiveDial). It used to start a server dialer run
                (dialerMode "productive") that never worked with the browser phone. From Agent
                Live View the calls go out on the viewer's phone. */}
              <Button
                size="sm"
                variant="outline"
                disabled={dialer.running || !canRunDialer}
                title={canRunDialer ? undefined : "Progressive Dial works on your own queue"}
                aria-busy={dialStarting === "progressive"}
                onClick={async () => {
                  if (dialStartingRef.current) {
                    beginDialStart("progressive"); // only shows "please wait"
                    return;
                  }
                  if (progressive.active) {
                    progressive.stop();
                    return;
                  }
                  if (!beginDialStart("progressive")) return;
                  try {
                    let target: QueueDebtor[];
                    let blocked: Set<string>;
                    try {
                      target = await fetchQueueTargets();
                      // In batches: the check takes at most 2,000 numbers a request, and a full
                      // queue can hold 6,000+ (it failed with SX-9000 for those agents, 2026-11-12).
                      const keys = [
                        ...new Set(
                          target
                            .map((d) => (d.phone ?? "").replace(/\D/g, "").slice(-10))
                            .filter((p) => p.length === 10),
                        ),
                      ];
                      blocked = new Set<string>();
                      for (let i = 0; i < keys.length; i += 1000) {
                        const hits = await checkDoNotCall({
                          data: {
                            accessToken: await getProgressiveToken(),
                            phones: keys.slice(i, i + 1000),
                          },
                        });
                        for (const h of hits) blocked.add(h);
                      }
                    } catch (e) {
                      toast.error(errorText(e, "Could not start Progressive Dial"));
                      return;
                    }
                    const plan = progressive.start(target, {
                      todayKey: todayIstKey(),
                      doNotCall: blocked,
                    });
                    const activeFilter = FILTERS.find((f) => f.key === queueFilter);
                    const left = [
                      plan.skippedCalledToday && `${plan.skippedCalledToday} already called today`,
                      plan.skippedDoNotCall && `${plan.skippedDoNotCall} on do-not-call`,
                    ].filter(Boolean);
                    if (!plan.ids.length) {
                      toast.error(
                        `No one to call in ${activeFilter && queueFilter !== "all" ? `"${activeFilter.label}"` : "this queue"}${left.length ? ` (${left.join(", ")})` : ""}`,
                      );
                      return;
                    }
                    toast.success(
                      `Progressive Dial: ${plan.ids.length} borrower${plan.ids.length === 1 ? "" : "s"}, one at a time${left.length ? ` — left out ${left.join(", ")}` : ""}`,
                    );
                  } finally {
                    endDialStart();
                  }
                }}
                className="gap-1.5 text-sm"
              >
                {dialStarting === "progressive" ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Starting…
                  </>
                ) : progressive.active ? (
                  <>
                    <Square className="h-3.5 w-3.5" />
                    Stop Progressive
                  </>
                ) : (
                  <>
                    <ListOrdered className="h-3.5 w-3.5" />
                    Progressive Dial
                  </>
                )}
              </Button>
            </div>
          )}
        </div>

        {/* ── Retained debtors — collapsible ── */}
        {(() => {
          const retained = retainedList.rows;
          if (!filterCounts.retained) return null;
          return (
            <div className="mb-3 rounded-xl border border-violet-400/30 bg-violet-500/5 overflow-hidden">
              <button
                type="button"
                onClick={() => setRetainedOpen((o) => !o)}
                className="w-full flex items-center justify-between px-4 py-2.5 text-left group"
              >
                <div className="flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full bg-violet-500 flex-shrink-0" />
                  <span className="text-sm font-semibold text-violet-600">Retained Debtors</span>
                  <span className="text-xs text-muted-foreground">
                    Carried over from previous month · {filterCounts.retained} accounts
                  </span>
                </div>
                <ChevronDown
                  className={cn(
                    "h-4 w-4 text-violet-500 transition-transform duration-200",
                    retainedOpen && "rotate-180",
                  )}
                />
              </button>
              {retainedOpen && (
                <div className="border-t border-violet-400/20">
                  <div className="overflow-auto max-h-[300px]">
                    <Table>
                      <TableHeader className="sticky top-0 bg-violet-500/5 z-10">
                        <TableRow>
                          <TableHead>Debtor</TableHead>
                          <TableHead>Phone</TableHead>
                          <TableHead className="text-right">Outstanding</TableHead>
                          <TableHead>DPD</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead>Scheduled</TableHead>
                          <TableHead className="text-right">Action</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {retained.map((d) => {
                          const b = bucketOf(d.dpd);
                          const dpdCls =
                            b === "X" || b === "1"
                              ? "bg-success/8 text-success/70 border-success/15"
                              : b === "2"
                                ? "bg-warning/8 text-warning-foreground/70 border-warning/15"
                                : "bg-destructive/8 text-destructive/70 border-destructive/15";
                          const statusMeta =
                            QUEUE_STATUS_META[d.queueStatus] ?? QUEUE_STATUS_META.fresh;
                          return (
                            <TableRow key={d.id} className="hover:bg-violet-500/5">
                              <TableCell>
                                <div className="font-medium text-sm">{d.name}</div>
                                <div className="text-[11px] text-muted-foreground">
                                  {d.loanReference ?? d.id} ·{" "}
                                  <span className="text-violet-500">from {d.retainedFrom}</span>
                                </div>
                              </TableCell>
                              <TableCell className="font-mono text-xs">{d.phone}</TableCell>
                              <TableCell className="text-right font-medium text-sm">
                                {formatINR(d.loanAmount)}
                              </TableCell>
                              <TableCell>
                                <Badge
                                  variant="outline"
                                  className={cn("font-medium text-xs", dpdCls)}
                                >
                                  {d.dpd}d
                                </Badge>
                              </TableCell>
                              <TableCell>
                                <Badge variant="outline" className={cn("text-xs", statusMeta.cls)}>
                                  {statusMeta.label}
                                </Badge>
                              </TableCell>
                              <TableCell className="text-xs text-muted-foreground">
                                {d.scheduledAt}
                              </TableCell>
                              <TableCell>
                                <div className="flex items-center justify-end gap-1">
                                  <Button
                                    size="sm"
                                    className="h-7 px-2 text-xs gap-1"
                                    onClick={() => startCall(d)}
                                  >
                                    <Phone className="h-3 w-3" />
                                    Call
                                  </Button>
                                  <Button
                                    size="sm"
                                    className="h-7 px-2 text-xs gap-1 bg-success text-success-foreground hover:bg-success/90"
                                  >
                                    <MessageCircle className="h-3 w-3" />
                                    WA
                                  </Button>
                                </div>
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>
                </div>
              )}
            </div>
          );
        })()}

        {/* Currently ringing — sits directly above the queue */}
        {!aiMode && (
          <div className="mt-3 flex items-center gap-3 rounded-xl border border-blue-400/25 bg-blue-500/5 px-4 py-2.5">
            <span className="h-3 w-3 rounded-full bg-blue-400 animate-pulse flex-shrink-0" />
            <span className="text-sm font-semibold text-blue-500">
              Currently Ringing:{" "}
              {dialer.running ? dialer.legs.filter((c) => c.status === "ringing").length : 0}
            </span>
            <span className="text-xs text-muted-foreground">outbound calls active right now</span>
            {/* Who is ringing — each name opens that borrower's profile. */}
            {dialer.running && (
              <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                {dialer.legs
                  .filter((c) => c.status === "ringing")
                  .map((c) => {
                    const debtor = findQueueDebtor(c.loanId);
                    return debtor ? (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => setProfileDebtor(debtor)}
                        title="Open this borrower's profile"
                        className="rounded-full border border-blue-400/30 bg-background px-2 py-0.5 text-xs font-medium text-primary hover:underline"
                      >
                        {debtor.name}
                      </button>
                    ) : (
                      <span
                        key={c.id}
                        className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground"
                      >
                        {c.debtor}
                      </span>
                    );
                  })}
              </div>
            )}
            {prodFilter !== "all" && (
              <button
                type="button"
                onClick={() => setProdFilter("all")}
                className="ml-auto text-xs text-primary hover:underline"
              >
                Clear filter ({prodFilter === "productive" ? "Productive" : "Non-Productive"}) ×
              </button>
            )}
          </div>
        )}

        {/* Status filter pills — never wraps; the pills scroll horizontally on their own so
            they always stay on one line. The overflow-x-auto that does that lives on THIS
            inner wrapper only, not on a shared ancestor of the dropdowns below — an ancestor
            with overflow-x set forces overflow-y to "auto" too (a CSS overflow-x/y coupling
            rule), which was silently clipping the Bucket/Disposition dropdown panels to this
            row's height instead of letting them float over the table. */}
        <div className="mt-3 flex items-center gap-2">
          <div className="flex min-w-0 flex-nowrap items-center gap-2 overflow-x-auto pb-1">
            {FILTERS.map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={() => setQueueFilter(f.key)}
                className={cn(
                  "inline-flex flex-shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-all duration-150",
                  queueFilter === f.key
                    ? f.key === "retained"
                      ? "bg-violet-600 text-white border-violet-600"
                      : "bg-foreground text-background border-foreground"
                    : "bg-muted/50 border-border text-muted-foreground hover:border-foreground/30 hover:text-foreground",
                )}
              >
                {f.label}
                <span
                  className={cn(
                    "rounded-full px-1.5 py-0 text-[10px] font-bold",
                    queueFilter === f.key ? "bg-white/20" : "bg-muted text-muted-foreground",
                  )}
                >
                  {filterCounts[f.key]}
                </span>
              </button>
            ))}
          </div>

          {/* Bucket + Disposition dropdowns + search — right side */}
          <div className="ml-auto flex flex-shrink-0 items-center gap-2">
            <div className="relative">
              <button
                type="button"
                onClick={() => setBucketDropOpen((o) => !o)}
                className={cn(
                  "flex items-center gap-1.5 h-7 rounded-lg border px-2.5 text-xs transition-all whitespace-nowrap",
                  bucketFilter !== "all"
                    ? "border-foreground bg-foreground text-background"
                    : "border-border bg-card text-muted-foreground hover:border-foreground/30 hover:text-foreground",
                )}
              >
                {bucketFilter === "all" ? "All Buckets" : BUCKET_META[bucketFilter].label}
                <ChevronDown className="h-3 w-3 opacity-60" />
              </button>
              {bucketDropOpen && (
                <div className="absolute right-0 top-full mt-1 z-30 w-40 rounded-lg border border-border bg-card shadow-lg py-1">
                  <button
                    type="button"
                    onClick={() => {
                      setBucketFilter("all");
                      setBucketDropOpen(false);
                    }}
                    className={cn(
                      "w-full text-left px-3 py-1.5 text-xs hover:bg-muted/50",
                      bucketFilter === "all"
                        ? "font-medium text-foreground"
                        : "text-muted-foreground",
                    )}
                  >
                    All Buckets
                  </button>
                  {(["X", "1", "2", "NPA", "WriteOff"] as DPDBucket[]).map((b) => (
                    <button
                      key={b}
                      type="button"
                      onClick={() => {
                        setBucketFilter(b);
                        setBucketDropOpen(false);
                      }}
                      className={cn(
                        "w-full text-left px-3 py-1.5 text-xs hover:bg-muted/50 flex items-center justify-between",
                        bucketFilter === b
                          ? "font-medium text-foreground"
                          : "text-muted-foreground",
                      )}
                    >
                      <span>{BUCKET_META[b].label}</span>
                      <span className="opacity-50">{bucketCounts.get(b) ?? 0}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="relative">
              <button
                type="button"
                onClick={() => setDispositionDropOpen((o) => !o)}
                className={cn(
                  "flex items-center gap-1.5 h-7 max-w-[160px] rounded-lg border px-2.5 text-xs transition-all",
                  dispositionFilter !== "all"
                    ? "border-foreground bg-foreground text-background"
                    : "border-border bg-card text-muted-foreground hover:border-foreground/30 hover:text-foreground",
                )}
              >
                <span className="truncate">
                  {dispositionFilter === "all"
                    ? "Disposition"
                    : reasonFilter === "all"
                      ? OUTCOME_META[dispositionFilter].label
                      : reasonFilter}
                </span>
                <ChevronDown className="h-3 w-3 flex-shrink-0 opacity-60" />
              </button>
              {dispositionDropOpen && (
                <div className="absolute right-0 top-full mt-1 z-30 w-64 rounded-lg border border-border bg-card shadow-lg py-1 max-h-96 overflow-y-auto">
                  <button
                    type="button"
                    onClick={() => {
                      setDispositionFilter("all");
                      setReasonFilter("all");
                      setDispositionDropOpen(false);
                    }}
                    className={cn(
                      "w-full text-left px-3 py-1.5 text-xs hover:bg-muted/50",
                      dispositionFilter === "all"
                        ? "font-medium text-foreground"
                        : "text-muted-foreground",
                    )}
                  >
                    All Dispositions
                  </button>
                  {(Object.keys(OUTCOME_META) as CallOutcome[]).map((code) => {
                    const reasons = OUTCOME_REASONS[code] ?? [];
                    const isExpanded = expandedDispositionOutcome === code;
                    return (
                      <div key={code}>
                        <div
                          className={cn(
                            "flex items-center justify-between hover:bg-muted/50",
                            dispositionFilter === code && reasonFilter === "all" && "bg-muted/30",
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setDispositionFilter(code);
                              setReasonFilter("all");
                              setDispositionDropOpen(false);
                            }}
                            className={cn(
                              "flex-1 text-left px-3 py-1.5 text-xs",
                              dispositionFilter === code
                                ? "font-medium text-foreground"
                                : "text-muted-foreground",
                            )}
                          >
                            {OUTCOME_META[code].label}
                          </button>
                          <span className="text-[10px] opacity-50 pr-1">
                            {ownOutcomeCounts.get(code) ?? 0}
                          </span>
                          {reasons.length > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedDispositionOutcome((o) => (o === code ? null : code))
                              }
                              className="px-2 py-1.5 text-muted-foreground hover:text-foreground"
                              title="Show reasons"
                            >
                              <ChevronDown
                                className={cn(
                                  "h-3 w-3 transition-transform",
                                  isExpanded && "rotate-180",
                                )}
                              />
                            </button>
                          )}
                        </div>
                        {isExpanded && (
                          <div className="border-l border-border ml-3 pl-2">
                            {reasons.map((reason) => {
                              const count = ownReasonCount(code, reason);
                              return (
                                <button
                                  key={reason}
                                  type="button"
                                  onClick={() => {
                                    setDispositionFilter(code);
                                    setReasonFilter(reason);
                                    setDispositionDropOpen(false);
                                  }}
                                  className={cn(
                                    "w-full text-left px-2 py-1 text-[11px] hover:bg-muted/50 flex items-center justify-between gap-2",
                                    dispositionFilter === code && reasonFilter === reason
                                      ? "font-medium text-foreground"
                                      : "text-muted-foreground",
                                  )}
                                >
                                  <span className="truncate">{reason}</span>
                                  {count > 0 && (
                                    <span className="opacity-50 flex-shrink-0">{count}</span>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            <div className="relative max-w-xs">
              <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
              <Input
                placeholder="Search debtor, loan…"
                value={queueSearch}
                onChange={(e) => setQueueSearch(e.target.value)}
                className="pl-7 h-7 text-xs"
              />
            </div>
            <Button
              size="sm"
              variant="outline"
              className="h-7 gap-1 text-xs whitespace-nowrap"
              onClick={async () =>
                exportCSV(
                  "call-queue.csv",
                  [
                    "Name",
                    "Loan ID",
                    "Phone",
                    "Outstanding",
                    "DPD",
                    "Status",
                    "Intensity (calls)",
                    "AI Score",
                    "Scheduled",
                  ],
                  (await fetchAllDebtorRows(queueQuery)).map((d) => [
                    d.name,
                    d.loanReference ?? d.id,
                    d.phone,
                    d.loanAmount,
                    d.dpd,
                    d.queueStatus,
                    d.callCount ?? "",
                    d.aiScore,
                    d.scheduledAt,
                  ]),
                )
              }
            >
              <FileDown className="h-3.5 w-3.5" />
              Export
            </Button>
          </div>
        </div>

        {/* No Answer split by reason (user, 2026-12-08): the reasons agents pick — Ringing, Busy,
            Switched Off, Does Not Exist… — as their own pills, so a list can be worked by
            reason. Same filter as the Disposition dropdown's No Answer reasons (the latest
            outcome logged by this queue's agent). */}
        {queueFilter === "no_answer" && (
          <div className="mt-2 flex min-w-0 flex-nowrap items-center gap-1.5 overflow-x-auto pb-1">
            <span className="flex-shrink-0 text-[11px] text-muted-foreground">Reason:</span>
            {[
              { reason: "all", count: null as number | null },
              ...(OUTCOME_REASONS.no_answer ?? [])
                .map((reason) => ({ reason, count: ownReasonCount("no_answer", reason) }))
                .filter((r) => r.count > 0)
                .sort((a, b) => (b.count ?? 0) - (a.count ?? 0)),
            ].map(({ reason, count }) => {
              const active =
                reason === "all"
                  ? reasonFilter === "all"
                  : dispositionFilter === "no_answer" && reasonFilter === reason;
              return (
                <button
                  key={reason}
                  type="button"
                  onClick={() => {
                    if (reason === "all") {
                      setDispositionFilter("all");
                      setReasonFilter("all");
                    } else {
                      setDispositionFilter("no_answer");
                      setReasonFilter(reason);
                    }
                  }}
                  className={cn(
                    "inline-flex flex-shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-all duration-150",
                    active
                      ? "bg-foreground text-background border-foreground"
                      : "bg-muted/40 border-border text-muted-foreground hover:border-foreground/30 hover:text-foreground",
                  )}
                >
                  {reason === "all" ? "All reasons" : reason}
                  {count !== null && <span className="opacity-60">{count}</span>}
                </button>
              );
            })}
          </div>
        )}

        <Card className="animate-in fade-in duration-400">
          <CardContent className="p-0">
            <div ref={queueScrollRef} className="overflow-auto max-h-[480px]">
              <Table>
                <TableHeader className="sticky top-0 bg-card z-10">
                  <TableRow>
                    {/* Debtor name — fixed left column, doesn't scroll with the rest of the
                        row's info; sortable A→Z. transform-gpu (translate3d(0,0,0)) forces its
                        own compositing layer — confirmed live that without it, Chromium lets a
                        non-sticky cell from elsewhere in the FIRST row (the one directly under
                        this sticky header) paint through this cell during horizontal scroll.
                        Only ever the first row — a sticky-header/sticky-column corner bug, not
                        a table-width issue (reproduced at both 32,900px and 4,600px). */}
                    <TableHead className="sticky left-0 z-20 w-[190px] max-w-[190px] bg-card shadow-[1px_0_0_0_var(--border)] transform-gpu">
                      <div className="flex items-center gap-2">
                        {aiMode && (
                          <Checkbox
                            aria-label="Select every account on this page"
                            checked={pageIds.length > 0 && pageIds.every((id) => picked.has(id))}
                            onCheckedChange={(v) => pick(pageIds, v === true)}
                          />
                        )}
                        <QColHead
                          label="Debtor"
                          sortKey="name"
                          activeSort={qSortKey}
                          sortDir={qSortDir}
                          onSort={toggleQSort}
                        />
                      </div>
                    </TableHead>
                    {/* Phone — number contains */}
                    <TableHead>
                      <PlainColHead
                        label="Phone"
                        activeFilter={!!filterPhone}
                        onFilterToggle={() =>
                          setOpenColFilter((o) => (o === "phone" ? null : "phone"))
                        }
                      >
                        {openColFilter === "phone" && (
                          <ColTextFilter
                            value={filterPhone}
                            placeholder="Digits, e.g. 98765"
                            inputMode="numeric"
                            onApply={(v) => {
                              setFilterPhone(v.replace(/\D/g, ""));
                              setOpenColFilter(null);
                            }}
                            onClose={() => setOpenColFilter(null)}
                          />
                        )}
                      </PlainColHead>
                    </TableHead>

                    {/* Outstanding — sort + range filter */}
                    <TableHead>
                      <QColHead
                        label="Outstanding"
                        sortKey="outstanding"
                        activeSort={qSortKey}
                        sortDir={qSortDir}
                        onSort={toggleQSort}
                        activeFilter={filterOutstanding !== "all"}
                        onFilterToggle={() =>
                          setOpenColFilter((o) => (o === "outstanding" ? null : "outstanding"))
                        }
                      >
                        {openColFilter === "outstanding" && (
                          <ColFilterDropdown onClose={() => setOpenColFilter(null)}>
                            {(
                              [
                                ["all", "All"],
                                ["lt1L", "< ₹1L"],
                                ["1to5L", "₹1L – ₹5L"],
                                ["gt5L", "> ₹5L"],
                              ] as [typeof filterOutstanding, string][]
                            ).map(([v, l]) => (
                              <ColFilterOption
                                key={v}
                                label={l}
                                active={filterOutstanding === v}
                                onClick={() => {
                                  setFilterOutstanding(v);
                                  setOpenColFilter(null);
                                }}
                              />
                            ))}
                          </ColFilterDropdown>
                        )}
                      </QColHead>
                    </TableHead>

                    {/* DPD — sort + range filter */}
                    <TableHead>
                      <QColHead
                        label="DPD"
                        sortKey="dpd"
                        activeSort={qSortKey}
                        sortDir={qSortDir}
                        onSort={toggleQSort}
                        activeFilter={filterDpd !== "all"}
                        onFilterToggle={() => setOpenColFilter((o) => (o === "dpd" ? null : "dpd"))}
                      >
                        {openColFilter === "dpd" && (
                          <ColFilterDropdown onClose={() => setOpenColFilter(null)}>
                            {(
                              [
                                ["all", "All DPD"],
                                ["lt30", "< 30 days"],
                                ["30to60", "30 – 60 days"],
                                ["61to90", "61 – 90 days"],
                                ["gt90", "> 90 days"],
                              ] as [typeof filterDpd, string][]
                            ).map(([v, l]) => (
                              <ColFilterOption
                                key={v}
                                label={l}
                                active={filterDpd === v}
                                onClick={() => {
                                  setFilterDpd(v);
                                  setOpenColFilter(null);
                                }}
                              />
                            ))}
                          </ColFilterDropdown>
                        )}
                      </QColHead>
                    </TableHead>

                    {/* Status — sort + value filter */}
                    <TableHead>
                      <QColHead
                        label="Status"
                        sortKey="status"
                        activeSort={qSortKey}
                        sortDir={qSortDir}
                        onSort={toggleQSort}
                        activeFilter={filterStatus !== "all"}
                        onFilterToggle={() =>
                          setOpenColFilter((o) => (o === "status" ? null : "status"))
                        }
                      >
                        {openColFilter === "status" && (
                          <ColFilterDropdown onClose={() => setOpenColFilter(null)}>
                            {(
                              [
                                ["all", "All"],
                                ...(
                                  Object.entries(QUEUE_STATUS_META) as [
                                    QueueDebtor["queueStatus"],
                                    { label: string },
                                  ][]
                                ).map(([k, m]) => [k, m.label]),
                              ] as [typeof filterStatus, string][]
                            ).map(([v, l]) => (
                              <ColFilterOption
                                key={v}
                                label={l}
                                active={filterStatus === v}
                                onClick={() => {
                                  setFilterStatus(v);
                                  setOpenColFilter(null);
                                }}
                              />
                            ))}
                          </ColFilterDropdown>
                        )}
                      </QColHead>
                    </TableHead>

                    {/* Intensity — times called; sort + band filter */}
                    <TableHead>
                      <QColHead
                        label="Intensity"
                        sortKey="intensity"
                        activeSort={qSortKey}
                        sortDir={qSortDir}
                        onSort={toggleQSort}
                        activeFilter={filterIntensity !== "all"}
                        onFilterToggle={() =>
                          setOpenColFilter((o) => (o === "intensity" ? null : "intensity"))
                        }
                      >
                        {openColFilter === "intensity" && (
                          <ColFilterDropdown onClose={() => setOpenColFilter(null)}>
                            {(
                              [["all", "All"], ...INTENSITY_BANDS] as [
                                typeof filterIntensity,
                                string,
                              ][]
                            ).map(([v, l]) => (
                              <ColFilterOption
                                key={v}
                                label={l}
                                active={filterIntensity === v}
                                onClick={() => {
                                  setFilterIntensity(v);
                                  setOpenColFilter(null);
                                }}
                              />
                            ))}
                          </ColFilterDropdown>
                        )}
                      </QColHead>
                    </TableHead>

                    {/* AI Score — sort + range filter */}
                    <TableHead>
                      <QColHead
                        label="Score"
                        sortKey="aiScore"
                        activeSort={qSortKey}
                        sortDir={qSortDir}
                        onSort={toggleQSort}
                        activeFilter={filterScore !== "all"}
                        onFilterToggle={() =>
                          setOpenColFilter((o) => (o === "score" ? null : "score"))
                        }
                      >
                        {openColFilter === "score" && (
                          <ColFilterDropdown onClose={() => setOpenColFilter(null)}>
                            {(
                              [
                                ["all", "All"],
                                ["high", "High (8–10)"],
                                ["mid", "Mid (5–7)"],
                                ["low", "Low (1–4)"],
                              ] as [typeof filterScore, string][]
                            ).map(([v, l]) => (
                              <ColFilterOption
                                key={v}
                                label={l}
                                active={filterScore === v}
                                onClick={() => {
                                  setFilterScore(v);
                                  setOpenColFilter(null);
                                }}
                              />
                            ))}
                          </ColFilterDropdown>
                        )}
                      </QColHead>
                    </TableHead>

                    {/* Scheduled — sortable */}
                    <TableHead>
                      <QColHead
                        label="Scheduled"
                        sortKey="scheduled"
                        activeSort={qSortKey}
                        sortDir={qSortDir}
                        onSort={toggleQSort}
                        activeFilter={filterScheduled !== "all"}
                        onFilterToggle={() =>
                          setOpenColFilter((o) => (o === "scheduled" ? null : "scheduled"))
                        }
                      >
                        {openColFilter === "scheduled" && (
                          <ColFilterDropdown onClose={() => setOpenColFilter(null)}>
                            {(
                              [["all", "All"], ...SCHEDULED_FILTERS] as [
                                typeof filterScheduled,
                                string,
                              ][]
                            ).map(([v, l]) => (
                              <ColFilterOption
                                key={v}
                                label={l}
                                active={filterScheduled === v}
                                onClick={() => {
                                  setFilterScheduled(v);
                                  setOpenColFilter(null);
                                }}
                              />
                            ))}
                          </ColFilterDropdown>
                        )}
                      </QColHead>
                    </TableHead>

                    {/* Reason ("Uploaded via <lender>") follows the portfolio, so its filter is
                        the portfolio filter. */}
                    <TableHead className="min-w-[160px]">
                      <PlainColHead
                        label="Reason"
                        activeFilter={activePortfolioFilter !== "all"}
                        onFilterToggle={() =>
                          setOpenColFilter((o) => (o === "reason" ? null : "reason"))
                        }
                      >
                        {openColFilter === "reason" && (
                          <ColFilterDropdown onClose={() => setOpenColFilter(null)}>
                            {[
                              { id: "all", name: "All portfolios", count: fullQueueCount },
                              ...portfolioOptions,
                            ].map((o) => (
                              <ColFilterOption
                                key={o.id}
                                label={`${o.name} (${o.count})`}
                                active={activePortfolioFilter === o.id}
                                onClick={() => {
                                  setPortfolioFilter(o.id);
                                  setOpenColFilter(null);
                                }}
                              />
                            ))}
                          </ColFilterDropdown>
                        )}
                      </PlainColHead>
                    </TableHead>

                    {/* Raw CSV columns — scroll past Reason to see them; see extraColumns. */}
                    {extraColumns.map((col) => (
                      <TableHead key={col} className="whitespace-nowrap min-w-[120px]">
                        <PlainColHead
                          label={col.replace(/_/g, " ")}
                          activeFilter={!!extraFilters[col]}
                          onFilterToggle={() =>
                            setOpenColFilter((o) => (o === `x:${col}` ? null : `x:${col}`))
                          }
                        >
                          {openColFilter === `x:${col}` && (
                            <ColTextFilter
                              value={extraFilters[col] ?? ""}
                              placeholder="Contains…"
                              onApply={(v) => {
                                setExtraFilter(col, v);
                                setOpenColFilter(null);
                              }}
                              onClose={() => setOpenColFilter(null)}
                            />
                          )}
                        </PlainColHead>
                      </TableHead>
                    ))}

                    {/* Reset all column filters */}
                    <TableHead className="sticky right-0 z-20 bg-card text-right shadow-[-1px_0_0_0_var(--border)] transform-gpu">
                      {qSortKey ||
                      filterOutstanding !== "all" ||
                      filterDpd !== "all" ||
                      filterScore !== "all" ||
                      filterIntensity !== "all" ||
                      filterStatus !== "all" ||
                      !!filterPhone ||
                      filterScheduled !== "all" ||
                      Object.keys(extraFilters).length > 0 ? (
                        <button
                          type="button"
                          onClick={() => {
                            setQSortKey(null);
                            setFilterOutstanding("all");
                            setFilterDpd("all");
                            setFilterScore("all");
                            setFilterIntensity("all");
                            setFilterStatus("all");
                            setFilterPhone("");
                            setFilterScheduled("all");
                            setExtraFilters({});
                          }}
                          className="text-[10px] text-primary hover:underline whitespace-nowrap"
                        >
                          Reset filters
                        </button>
                      ) : (
                        <span className="text-muted-foreground text-xs font-medium uppercase tracking-wider">
                          Actions
                        </span>
                      )}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {/* Zero-height spacer row, ALWAYS first. Confirmed live (screen recording +
                      manual retest) that the row directly under a sticky thead, in a table
                      that also has a sticky left column, is where Chromium lets a non-sticky
                      cell elsewhere in that row paint through the sticky one during horizontal
                      scroll — reproduced at three different table widths, survived
                      will-change:transform and transform-gpu on the sticky cells themselves.
                      Making that position a real (if invisible) row means whatever corner case
                      Chromium mishandles lands here instead of on an actual debtor's row. */}
                  <TableRow aria-hidden className="h-0 leading-none">
                    <TableCell colSpan={10 + extraColumns.length} className="h-0 p-0 border-0" />
                  </TableRow>
                  {queueRows.length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={10 + extraColumns.length}
                        className="text-center py-12 text-muted-foreground text-sm"
                      >
                        {queueList.loading
                          ? "Loading queue…"
                          : queueList.error
                            ? `Couldn't load the queue: ${queueList.error}`
                            : "No debtors match this filter."}
                      </TableCell>
                    </TableRow>
                  ) : (
                    queuePaged.pageItems.map((d, i) => (
                      <QueueRow
                        key={d.id}
                        d={d}
                        index={i}
                        onCall={startCall}
                        onView={setProfileDebtor}
                        loggedOutcome={loggedOutcomes[d.id]}
                        extraColumns={extraColumns}
                        aiQueue={aiQueue}
                        picked={aiMode ? picked.has(d.id) : undefined}
                        onPick={aiMode ? (on) => pick([d.id], on) : undefined}
                      />
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
            <ListPager
              paged={queuePaged}
              scrollTo={queueScrollRef}
              noun="debtors"
              className="border-t border-border px-4"
            />
          </CardContent>
        </Card>
      </section>

      {/* ── Activity history — moved to its own page ── */}
      <section>
        <Link
          to="/dashboard/history"
          className="group flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 transition-all hover:border-foreground/30 hover:shadow-sm"
        >
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-muted flex-shrink-0">
            <Clock className="h-4 w-4 text-muted-foreground" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-foreground">Activity History</div>
            <div className="text-xs text-muted-foreground">
              Full call, IVR &amp; SMS history with filters — now on its own page.
            </div>
          </div>
          <span className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-primary group-hover:underline flex-shrink-0">
            Open <ArrowRightLeft className="h-3.5 w-3.5" />
          </span>
        </Link>
      </section>

      {/* ── Active Call ── */}
      {activeCall && activeCall.view === "panel" && (
        <ActiveCallPanel
          call={activeCall}
          banner={
            dialer.running && activeDialMode === "predictive" ? (
              <WaitingBanner liveCalls={dialer.legs} actions={waitingActions} />
            ) : undefined
          }
          disposition={disposition}
          onDisposition={setDisposition}
          onMarkAnswered={() =>
            setActiveCall((c) => (c && c.phase === "ringing" ? { ...c, phase: "connected" } : c))
          }
          onToggleRingingDetails={() =>
            setActiveCall((c) => (c ? { ...c, expandRinging: !c.expandRinging } : c))
          }
          onEnd={() => endCall()}
          onSubmit={submitDisposition}
          onSwitchView={() => setActiveCall((c) => (c ? { ...c, view: "modal" } : null))}
          onMinimize={() => setActiveCall((c) => (c ? { ...c, view: "minimized" } : null))}
          onAddPhone={handleAddPhone}
          onCallNumber={handleCallNumber}
          onOpenProfile={() => setProfileDebtor(activeCall.debtor)}
        />
      )}
      {activeCall && activeCall.view === "modal" && (
        <ActiveCallModal
          call={activeCall}
          banner={
            dialer.running && activeDialMode === "predictive" ? (
              <WaitingBanner liveCalls={dialer.legs} actions={waitingActions} />
            ) : undefined
          }
          disposition={disposition}
          onDisposition={setDisposition}
          onMarkAnswered={() =>
            setActiveCall((c) => (c && c.phase === "ringing" ? { ...c, phase: "connected" } : c))
          }
          onToggleRingingDetails={() =>
            setActiveCall((c) => (c ? { ...c, expandRinging: !c.expandRinging } : c))
          }
          onEnd={() => endCall()}
          onSubmit={submitDisposition}
          onSwitchView={() => setActiveCall((c) => (c ? { ...c, view: "panel" } : null))}
          onMinimize={() => setActiveCall((c) => (c ? { ...c, view: "minimized" } : null))}
          onAddPhone={handleAddPhone}
          onCallNumber={handleCallNumber}
          onOpenProfile={() => setProfileDebtor(activeCall.debtor)}
        />
      )}

      {/* ── Incoming AI transfer — only shown while the agent is already on a call ── */}
      {incomingTransfer && (
        <IncomingTransferNotification
          debtor={incomingTransfer.debtor}
          from={incomingTransfer.from}
          onTake={takeTransfer}
          onForward={forwardTransfer}
        />
      )}

      {/* ── Floating Dialing Board (bottom-left) — every number currently ringing at once.
          Progressive Dial (dialerMode "productive") never has more than one, so it gets its
          own sequential board below instead. ── */}
      {dialer.running && activeDialMode !== "productive" && (
        <DialingBoard
          liveCalls={dialer.legs}
          paused={dialer.paused}
          skippedCalledToday={dialer.skippedCalledToday}
          waiting={waitingActions}
        />
      )}

      {/* ── Floating Progressive Dial Board (bottom-left) — one debtor at a time, in list order ── */}
      {dialer.running && activeDialMode === "productive" && (
        <ProductiveDialBoard
          targets={productiveTargets}
          liveCalls={dialer.legs}
          onStop={() => {
            dialer.stop();
            setActiveDialMode(null);
          }}
        />
      )}

      {/* ── Floating Live Calls Panel (bottom-right) — fed by engine legs ── */}
      {dialer.running && dialer.legs.length > 0 && (
        <LiveCallsPanel
          liveCalls={dialer.legs}
          onDismiss={() => {
            dialer.stop();
            setActiveDialMode(null);
          }}
          onTake={(lc) => {
            // Join the live line (attributed to the board that produced it — activeDialMode is
            // the INTERNAL enum; dialModeFromDialerMode untangles it). Never redial: the
            // borrower is already on it.
            joinedLegs.current.add(lc.id);
            if (!joinLiveLeg(lc)) toast.error(`Couldn't open ${lc.debtor}'s account`);
          }}
          onTransfer={(lc) => {
            // Transferring a live leg is a provider-side operation this app cannot perform —
            // see PROVIDER_CALL_CONTROL in active-call.tsx. Say so rather than claiming it
            // reached another agent.
            toast(`Transfer is not available yet — ${lc.debtor} is still on your line`);
          }}
          onEndLeg={(lc) => {
            dialer
              .endLeg(lc.id)
              .then(() => toast.success(`Ended call with ${lc.debtor}`))
              .catch((e) => toast.error(errorText(e, "Failed to end call")));
          }}
        />
      )}

      {/* ── Progressive Dial bar (bottom-centre) ── */}
      {canRunDialer && !aiMode && (
        <ProgressiveStrip dial={progressive} onClose={progressive.stop} />
      )}

      {/* ── Escalation Modal ── */}
      {escalationCall && (
        <EscalationModal
          debtor={escalationCall.debtor}
          prefillNotes={escalationCall.notes}
          agentId={actingAgentId}
          agentName={actingAgentName}
          onClose={() => setEscalationCall(null)}
        />
      )}

      {/* ── Debtor Profile Sheet ── */}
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
            <DebtorProfile
              d={profileDebtor}
              onClose={() => setProfileDebtor(null)}
              onCall={(d) => startCall(d as QueueDebtor)}
            />
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

// ─── Queue Row ────────────────────────────────────────────────────────────────

function QueueRow({
  d,
  index,
  onCall,
  onView,
  loggedOutcome,
  extraColumns,
  aiQueue,
  picked,
  onPick,
}: {
  d: QueueDebtor;
  index: number;
  onCall: (d: QueueDebtor) => void;
  onView: (d: QueueDebtor) => void;
  loggedOutcome?: { outcome: CallOutcome; time: string };
  extraColumns: string[];
  aiQueue?: AiQueue;
  /** AI Queue only: a tick box, and the AI's button. */
  picked?: boolean;
  onPick?: (on: boolean) => void;
}) {
  const ai = aiQueue?.latestOf(d.id);
  const aiTalking = aiQueue?.live?.debtorId === d.id && aiQueue.live.phase === "talking";
  const uploadedExtra = (d as QueueDebtor & { _uploadedExtra?: Record<string, string> })
    ._uploadedExtra;
  const b = bucketOf(d.dpd);
  const dpdCls =
    b === "X" || b === "1"
      ? "bg-success/8 text-success/70 border-success/15"
      : b === "2"
        ? "bg-warning/8 text-warning-foreground/70 border-warning/15"
        : "bg-destructive/8 text-destructive/70 border-destructive/15";
  const scoreCls =
    d.aiScore >= 8
      ? "bg-success text-success-foreground"
      : d.aiScore >= 5
        ? "bg-warning text-warning-foreground"
        : "bg-destructive text-destructive-foreground";
  const statusMeta = QUEUE_STATUS_META[d.queueStatus] ?? QUEUE_STATUS_META.fresh;
  return (
    <TableRow
      className={cn(
        "animate-in fade-in duration-300 hover:bg-primary/5 cursor-pointer align-top",
        loggedOutcome && "bg-success/3",
        aiTalking && "bg-success/10",
      )}
      style={{ animationDelay: `${Math.min(index * 25, 400)}ms` }}
    >
      {/* Fixed left column — stays put while the rest of the row's info scrolls sideways.
          w/max-w + overflow-hidden keeps a long loan reference from bleeding into the Phone
          column that sits right next to it (it isn't sticky, so nothing pushes it out of the
          way — it just gets painted over unless this column's content is clipped).
          Found the real cause of the "ghosting" bug this shipped with: bg-success/5 is 5%
          OPACITY — a sticky cell needs an opaque background to hide the columns scrolled
          underneath it, and this one let ~95% of whatever was behind it show straight
          through, which only ever showed up on rows with a logged outcome because that's the
          one thing gating this branch. color-mix produces a solid (fully opaque) color that
          looks the same but doesn't have that problem; bg-success/5 must never come back
          here even though it's the app's normal way to tint a highlighted row elsewhere. */}
      <TableCell
        className={cn(
          "sticky left-0 z-10 w-[190px] max-w-[190px] overflow-hidden shadow-[1px_0_0_0_var(--border)]",
          onPick && "w-[230px] max-w-[230px]",
          aiTalking
            ? "bg-[color-mix(in_oklab,var(--success)_18%,var(--card))]"
            : loggedOutcome
              ? "bg-[color-mix(in_oklab,var(--success)_5%,var(--card))]"
              : "bg-card",
        )}
      >
        <div className="flex items-start gap-2">
          {onPick && (
            <Checkbox
              className="mt-0.5"
              aria-label={`Select ${d.name}`}
              checked={picked}
              onCheckedChange={(v) => onPick(v === true)}
            />
          )}
          <button
            type="button"
            onClick={() => onView(d)}
            className="block w-full min-w-0 text-left hover:underline decoration-primary/40 underline-offset-2"
          >
            <div className="truncate font-medium text-sm text-foreground">{d.name}</div>
            {/* Each on its own block-level line — never sharing a line with the ID — so there
              is no flex-wrap reflow for a sticky cell to get wrong. A flex row here (even with
              wrapping) could end up transiently painting the ID and the badge on top of each
              other for the first row in the list; stacked block lines can't. */}
            <div className="truncate text-[11px] text-muted-foreground">
              {d.loanReference ?? d.id}
            </div>
            {/* Always rendered, at a fixed height, whether or not there's a badge to show —
              confirmed live (screen recording + manual retest across multiple debtors) that
              rows with a badge (taller, 3 lines) vs. without (2 lines) is the actual thing
              that triggers Chromium's sticky-cell ghosting bug here, not row position — a
              spacer row and transform-gpu on the cell both failed to stop it, but this cell's
              own height varying between rows is the one variable that correlated with every
              reproduction. Reserving the same height on every row removes that variable. */}
            <div className="mt-0.5 flex h-[15px] items-center gap-1 text-[11px]">
              {d.retained && <span className="text-violet-500 font-semibold">· Retained</span>}
              {ai && <AiRowBadge item={ai} />}
              {loggedOutcome && !ai && (
                <span
                  className={cn(
                    "inline-flex items-center gap-0.5 rounded px-1 py-px text-[9px] font-bold border",
                    OUTCOME_META[loggedOutcome.outcome].cls,
                  )}
                >
                  <Check className="h-2.5 w-2.5" />
                  {OUTCOME_META[loggedOutcome.outcome].label} · {loggedOutcome.time}
                </span>
              )}
            </div>
          </button>
        </div>
      </TableCell>
      <TableCell className="font-mono text-xs text-foreground">{d.phone}</TableCell>
      <TableCell className="text-right font-medium text-sm">{formatINR(d.loanAmount)}</TableCell>
      <TableCell>
        <Badge variant="outline" className={cn("font-medium text-xs", dpdCls)}>
          {d.dpd}d
        </Badge>
      </TableCell>
      <TableCell>
        <Badge variant="outline" className={cn("text-xs", statusMeta.cls)}>
          {statusMeta.label}
        </Badge>
      </TableCell>
      <TableCell
        className="text-sm tabular-nums"
        title={
          d.callCount == null
            ? undefined
            : `Called ${d.callCount} time${d.callCount === 1 ? "" : "s"} (by anyone)`
        }
      >
        {d.callCount == null ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          <span
            className={cn(
              "font-medium",
              d.callCount === 0
                ? "text-muted-foreground"
                : d.callCount > 10
                  ? "text-destructive"
                  : d.callCount > 5
                    ? "text-warning-foreground"
                    : "text-foreground",
            )}
          >
            {d.callCount}×
          </span>
        )}
      </TableCell>
      <TableCell>
        <span
          className={cn(
            "flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold",
            scoreCls,
          )}
        >
          {d.aiScore}
        </span>
      </TableCell>
      <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
        {d.scheduledAt}
      </TableCell>
      <TableCell>
        <p className="text-xs text-foreground/80 max-w-[160px] leading-snug">{d.scoreReason}</p>
      </TableCell>
      {/* Raw CSV columns — same key set/order as the header; "—" where this debtor's own
          upload didn't carry that column (different portfolios in one queue can differ). */}
      {extraColumns.map((col) => (
        <TableCell key={col} className="text-xs text-foreground/80 whitespace-nowrap">
          {uploadedExtra?.[col] || "—"}
        </TableCell>
      ))}
      {/* Fixed right column — Call/WA stay put while the row scrolls sideways too. Same
          opaque-background fix as the left sticky cell above — see that comment. */}
      <TableCell
        className={cn(
          "sticky right-0 z-10 shadow-[-1px_0_0_0_var(--border)]",
          loggedOutcome ? "bg-[color-mix(in_oklab,var(--success)_5%,var(--card))]" : "bg-card",
        )}
      >
        <div className="flex items-center justify-end gap-1">
          <Button
            size="sm"
            className="h-7 px-2 text-xs gap-1 active:scale-95"
            onClick={() => onCall(d)}
            disabled={ai?.status === "calling"}
            title={ai?.status === "calling" ? "The AI is on a call with them" : undefined}
          >
            <Phone className="h-3 w-3" />
            Call
          </Button>
          {onPick ? (
            <AiRowButton debtorId={d.id} talking={aiTalking} />
          ) : (
            <Button
              size="sm"
              className="h-7 px-2 text-xs gap-1 bg-success text-success-foreground hover:bg-success/90 active:scale-95"
            >
              <MessageCircle className="h-3 w-3" />
              WA
            </Button>
          )}
        </div>
      </TableCell>
    </TableRow>
  );
}

// ─── Queue column sort + filter head ─────────────────────────────────────────

function QColHead({
  label,
  sortKey,
  activeSort,
  sortDir,
  onSort,
  activeFilter,
  onFilterToggle,
  children,
}: {
  label: string;
  sortKey: QueueSortKey;
  activeSort: QueueSortKey | null;
  sortDir: "asc" | "desc";
  onSort: (k: QueueSortKey) => void;
  // Omit both for columns that have no filter — the filter button is then hidden.
  activeFilter?: boolean;
  onFilterToggle?: () => void;
  children?: React.ReactNode;
}) {
  const isActive = activeSort === sortKey;
  const SortIcon = !isActive ? ArrowUpDown : sortDir === "asc" ? ArrowUp : ArrowDown;
  return (
    <div className="relative flex items-center gap-0.5">
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={cn(
          "inline-flex items-center gap-1 text-xs font-medium uppercase tracking-wider transition-colors hover:text-foreground whitespace-nowrap",
          isActive ? "text-foreground" : "text-muted-foreground",
        )}
      >
        {label}
        <SortIcon className="h-3 w-3 flex-shrink-0" />
      </button>
      {onFilterToggle && (
        <button
          type="button"
          onClick={onFilterToggle}
          className={cn(
            "ml-0.5 rounded p-0.5 transition-colors hover:bg-muted/60",
            activeFilter ? "text-primary" : "text-muted-foreground/50 hover:text-muted-foreground",
          )}
        >
          <Filter className="h-3 w-3" />
        </button>
      )}
      {children}
    </div>
  );
}

/** A column heading with a filter but no sort. */
function PlainColHead({
  label,
  activeFilter,
  onFilterToggle,
  children,
}: {
  label: string;
  activeFilter: boolean;
  onFilterToggle: () => void;
  children?: React.ReactNode;
}) {
  return (
    <div className="relative flex items-center gap-0.5">
      <span
        className={cn(
          "text-xs font-medium uppercase tracking-wider whitespace-nowrap",
          activeFilter ? "text-foreground" : "text-muted-foreground",
        )}
      >
        {label}
      </span>
      <button
        type="button"
        onClick={onFilterToggle}
        aria-label={`Filter ${label}`}
        className={cn(
          "ml-0.5 rounded p-0.5 transition-colors hover:bg-muted/60",
          activeFilter ? "text-primary" : "text-muted-foreground/50 hover:text-muted-foreground",
        )}
      >
        <Filter className="h-3 w-3" />
      </button>
      {children}
    </div>
  );
}

/** A "contains" box for a text column: Enter or Apply sets it, Clear removes it. */
function ColTextFilter({
  value,
  placeholder,
  inputMode,
  onApply,
  onClose,
}: {
  value: string;
  placeholder: string;
  inputMode?: "numeric";
  onApply: (v: string) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(value);
  return (
    <ColFilterDropdown onClose={onClose}>
      <form
        className="flex w-[220px] flex-col gap-2 px-2 py-1.5 normal-case tracking-normal"
        onSubmit={(e) => {
          e.preventDefault();
          onApply(draft);
        }}
      >
        <Input
          autoFocus
          value={draft}
          inputMode={inputMode}
          placeholder={placeholder}
          onChange={(e) => setDraft(e.target.value)}
          className="h-7 text-xs"
        />
        <div className="flex justify-end gap-1">
          {value && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-[11px]"
              onClick={() => onApply("")}
            >
              Clear
            </Button>
          )}
          <Button type="submit" size="sm" className="h-6 px-2 text-[11px]">
            Apply
          </Button>
        </div>
      </form>
    </ColFilterDropdown>
  );
}

function ColFilterDropdown({
  onClose,
  children,
}: {
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <>
      <div className="fixed inset-0 z-30" onClick={onClose} />
      <div className="absolute left-0 top-full mt-1 z-40 min-w-[140px] rounded-lg border border-border bg-card shadow-xl py-1 animate-in fade-in zoom-in-95 duration-100">
        {children}
      </div>
    </>
  );
}

function ColFilterOption({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "w-full text-left px-3 py-1.5 text-xs transition-colors hover:bg-muted/50 flex items-center justify-between gap-2",
        active ? "text-foreground font-semibold" : "text-muted-foreground",
      )}
    >
      {label}
      {active && <span className="h-1.5 w-1.5 rounded-full bg-primary flex-shrink-0" />}
    </button>
  );
}

// ─── Incoming Transfer Notification ───────────────────────────────────────────
// Prominent, high-visibility prompt shown ONLY when the agent is already on a call
// and the AI hands over another connected debtor. Sits top-center, above everything.

function IncomingTransferNotification({
  debtor,
  from,
  onTake,
  onForward,
}: {
  debtor: QueueDebtor;
  from: string;
  onTake: () => void;
  onForward: () => void;
}) {
  return (
    <div className="fixed inset-x-0 top-4 z-[60] flex justify-center px-4 pointer-events-none">
      <div className="pointer-events-auto w-full max-w-md rounded-2xl border-2 border-amber-400/60 bg-card shadow-2xl shadow-black/30 animate-in slide-in-from-top-4 fade-in duration-300 overflow-hidden">
        <div className="flex items-center gap-2 bg-amber-500/15 px-4 py-2 border-b border-amber-400/30">
          <PhoneForwarded className="h-4 w-4 text-amber-600 animate-pulse flex-shrink-0" />
          <span className="text-sm font-bold text-amber-700">Incoming call transfer</span>
          <span className="ml-auto text-[11px] font-medium text-amber-600/80">from {from}</span>
        </div>
        <div className="px-4 py-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-full bg-amber-500/15 flex-shrink-0">
              <span className="text-base font-bold text-amber-700">{debtor.name.charAt(0)}</span>
            </div>
            <div className="min-w-0">
              <div className="text-base font-semibold text-foreground truncate">{debtor.name}</div>
              <div className="text-xs text-muted-foreground">
                {debtor.loanReference ?? debtor.id} · {debtor.phone}
              </div>
            </div>
            <div className="ml-auto text-right flex-shrink-0">
              <div className="text-sm font-bold text-foreground tabular-nums">
                {formatINR(debtor.loanAmount)}
              </div>
              <div className="text-[11px] text-muted-foreground">{debtor.dpd}d overdue</div>
            </div>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            You're already on a call. Take this over to connect now, or forward it to the next
            available agent.
          </p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <Button
              onClick={onTake}
              className="h-10 gap-1.5 bg-success text-success-foreground hover:bg-success/90"
            >
              <Phone className="h-4 w-4" />
              Take Call
            </Button>
            <Button onClick={onForward} variant="outline" className="h-10 gap-1.5">
              <PhoneForwarded className="h-4 w-4" />
              Forward
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
