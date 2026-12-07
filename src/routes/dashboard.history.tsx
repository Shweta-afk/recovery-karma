import { createFileRoute } from "@tanstack/react-router";
import { RecordingAudio } from "@/components/telephony/recording-audio";
import { useEffect, useMemo, useState } from "react";
import {
  Phone,
  BotMessageSquare,
  MessageSquare,
  Radio,
  Search,
  FileDown,
  ArrowUpRight,
  ArrowDownLeft,
} from "lucide-react";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { CopyButton } from "@/components/ui/copy-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
import { formatINR } from "@/lib/mock-debtors";
import {
  backfillRecordings,
  getAgentDispositions,
  refreshDispositions,
  type DispositionRecord,
} from "@/lib/disposition-store";
import { listMissedInboundForAgent, type MissedInboundEntry } from "@/lib/telephony-actions.server";
import { getAccessToken } from "@/lib/access-token";
import { useAuth } from "@/lib/auth";
import { DIAL_MODE_META, UNKNOWN_DIAL_MODE_LABEL, type DialMode } from "@/lib/call-queue/types";
import { DateRangeFilter } from "@/components/date-range-filter";
import { EMPTY_RANGE, inDateRange, isRangeActive, type DateRange } from "@/lib/date-filter";
import { useActiveTeam } from "@/lib/active-team-store";
import { useCanCall } from "@/lib/calling-access";
import { requestRedial } from "@/lib/redial";
import { useTeamAgents, useRoster, withSelf } from "@/lib/team-store";

export const Route = createFileRoute("/dashboard/history")({
  head: () => ({
    meta: [
      { title: "Activity History · SamvadX" },
      {
        name: "description",
        content: "Full contact history across calls, IVR and SMS with filters.",
      },
    ],
  }),
  component: ActivityHistoryPage,
});

// ─── Types & metadata ─────────────────────────────────────────────────────────

type Channel = "call_agent" | "call_ai" | "ivr" | "sms";
type Tone = "positive" | "neutral" | "negative";

interface ActivityEvent {
  id: string;
  date: string; // "30 Jun 2026"
  day: DayBucket;
  time: string; // "09:02"
  debtorName: string;
  loanId: string;
  contact: string; // phone number
  channel: Channel;
  direction: "outbound" | "inbound";
  actor: string; // "Ravi M." | "AI Bot" | "System"
  result: string; // outcome / delivery status label
  tone: Tone;
  detail: string;
  amount?: number | null;
  /** Provider-hosted recording, when the provider has published one. */
  recordingUrl?: string;
  /** Presence (regardless of recordingUrl) means the call actually connected and has
   * something to backfill a recording from — distinguishes "pending" from "never happened". */
  providerCallId?: string;
  /** How the call was placed. Undefined for rows logged before dial_mode existed, and for
   * non-call events (SMS), which have no dial mode by definition. */
  dialMode?: DialMode;
  /** ISO timestamp, kept for sorting — `date`/`time` are display-only. */
  rawTime: string;
}

const CHANNEL_META: Record<
  Channel,
  { label: string; short: string; icon: typeof Phone; cls: string; dot: string }
> = {
  call_agent: {
    label: "Agent Call",
    short: "Call",
    icon: Phone,
    cls: "bg-slate-500/8 text-foreground/80 border-border",
    dot: "bg-foreground",
  },
  call_ai: {
    label: "AI Call",
    short: "AI Call",
    icon: BotMessageSquare,
    cls: "bg-violet-500/8 text-violet-600/80 border-violet-400/20",
    dot: "bg-violet-500",
  },
  ivr: {
    label: "IVR",
    short: "IVR",
    icon: Radio,
    cls: "bg-teal-500/8 text-teal-600/80 border-teal-400/20",
    dot: "bg-teal-500",
  },
  sms: {
    label: "SMS",
    short: "SMS",
    icon: MessageSquare,
    cls: "bg-blue-500/8 text-blue-600/80 border-blue-400/20",
    dot: "bg-blue-500",
  },
};

const TONE_CLS: Record<Tone, string> = {
  positive: "bg-success/8 text-success/80 border-success/20",
  neutral: "bg-muted text-muted-foreground border-border",
  negative: "bg-destructive/8 text-destructive/70 border-destructive/20",
};

// ─── Real activity feed ───────────────────────────────────────────────────────
// Built from call_logs (via the disposition store) rather than a fixture.

export type DayBucket = "today" | "yesterday" | "older";

function dayBucket(d: Date, now: Date): DayBucket {
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(d)) / 86_400_000);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : "older";
}

/** Outcome -> the colour-coded tone the table already renders. */
const OUTCOME_TONE: Record<string, Tone> = {
  paid: "positive",
  promised: "positive",
  settlement: "positive",
  callback: "neutral",
  no_answer: "neutral",
  voicemail: "neutral",
  refused: "negative",
  dispute: "negative",
};

const OUTCOME_LABEL: Record<string, string> = {
  paid: "Paid",
  promised: "PTP",
  refused: "Refused",
  no_answer: "No Answer",
  voicemail: "Voicemail",
  dispute: "Dispute",
  callback: "Callback",
  settlement: "Settlement",
};

// Canonical display order for the disposition chip row below — same fixed set regardless
// of what's actually in the data, matching how the channel chip row above it behaves.
const OUTCOME_ORDER = Object.keys(OUTCOME_LABEL);

function channelFor(callType: DispositionRecord["callType"]): Channel {
  if (callType === "ai" || callType === "bot") return "call_ai";
  if (callType === "ivr") return "ivr";
  return "call_agent";
}

export function toActivityEvents(disps: DispositionRecord[], now = new Date()): ActivityEvent[] {
  return disps
    .map((d): ActivityEvent => {
      const at = new Date(d.time);
      const amount = d.paidAmount ?? d.ptpAmount ?? null;
      return {
        id: d.id,
        date: at.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }),
        day: dayBucket(at, now),
        time: at.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false }),
        debtorName: d.debtorName || d.phone || "Unknown",
        // call_logs has no loan reference; the portfolio is the closest grouping we hold.
        loanId: d.portfolioName ?? "",
        contact: d.phone,
        channel: channelFor(d.callType),
        dialMode: d.dialMode,
        direction: "outbound",
        actor: d.agentName || d.agentId || "System",
        result: OUTCOME_LABEL[d.outcome] ?? d.outcome,
        tone: OUTCOME_TONE[d.outcome] ?? "neutral",
        detail: d.notes,
        amount,
        recordingUrl: d.recordingUrl,
        providerCallId: d.providerCallId,
        rawTime: d.time,
      };
    })
    .sort((a, b) => +new Date(b.rawTime) - +new Date(a.rawTime));
}

/** Missed incoming calls as history rows: inbound, "Missed call", and whether anyone called the
 *  number back since. */
function missedToEvents(rows: MissedInboundEntry[], now = new Date()): ActivityEvent[] {
  return rows.map((m) => {
    const at = new Date(m.at);
    return {
      id: `missed-${m.id}`,
      date: at.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }),
      day: dayBucket(at, now),
      time: at.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false }),
      debtorName: m.debtorName || m.phone || "Unknown caller",
      loanId: m.loanReference ?? "",
      contact: m.phone ?? "",
      channel: "call_agent",
      direction: "inbound",
      actor: "Incoming",
      result: MISSED_CALL_LABEL,
      tone: m.calledBack ? "neutral" : "negative",
      detail: m.calledBack
        ? "Missed incoming call — called back since"
        : "Missed incoming call — not called back yet",
      rawTime: m.at,
    };
  });
}

const MISSED_CALL_LABEL = "Missed call";

// ─── Page ─────────────────────────────────────────────────────────────────────

const CHANNEL_ORDER: Channel[] = ["call_agent", "call_ai", "ivr", "sms"];

function ActivityHistoryPage() {
  const [channel, setChannel] = useState<Channel | "all">("all");
  const [result, setResult] = useState<string>("all");
  const [day, setDay] = useState<"all" | DayBucket>("all");
  // "unknown" is its own selectable bucket, not folded into any real mode — those rows
  // predate dial_mode and their true mode is genuinely not known.
  const [dialMode, setDialMode] = useState<DialMode | "unknown" | "all">("all");
  // Kept alongside the today/yesterday/older dropdown rather than replacing it: the dropdown
  // is the one-click common case, this is "show me the 14th". Both apply (AND), so picking a
  // date while the dropdown says Yesterday correctly yields nothing unless they agree.
  const [dateRange, setDateRange] = useState<DateRange>(EMPTY_RANGE);
  const [search, setSearch] = useState("");

  const { user } = useAuth();
  const myId = user?.email ?? user?.id ?? "";
  // Call again from a row (2026-11-30), like Call Queue's Call button. Agents always; managers
  // where the company lets managers call — the same rule as the Manual Dial dock that places it.
  const canCall = useCanCall() === true;

  // A manager/admin can view any agent they're responsible for, not just their own calls — the
  // underlying cache already has team-wide data (RLS scopes it for Call Audit), this page just
  // used to hard-filter to "me" for everyone. Agents get no picker: viewingAgentId stays myId.
  const { activeTeam } = useActiveTeam(myId);
  const teamAgents = useTeamAgents(user?.role === "manager" ? activeTeam?.id : undefined);
  const orgRoster = useRoster(user?.role === "admin");
  const pickerAgents =
    user?.role === "admin" ? orgRoster : user?.role === "manager" ? withSelf(teamAgents, myId) : [];
  const [viewingAgentId, setViewingAgentId] = useState(myId);

  // Render the cached dispositions immediately, then refresh from call_logs. The store
  // broadcasts `dispositions-updated` after each write, so a call dispositioned elsewhere
  // in the app shows up here without a reload. Filtered to whichever agent is being viewed —
  // "myself" by default, or another team member a manager/admin picked above.
  const [disps, setDisps] = useState<DispositionRecord[]>(() =>
    getAgentDispositions(viewingAgentId),
  );
  useEffect(() => {
    const load = () => setDisps(getAgentDispositions(viewingAgentId));
    window.addEventListener("dispositions-updated", load);
    refreshDispositions()
      .then(() => {
        load();
        // Recordings are published after the call is logged, so ask the provider for any
        // that were still missing. Failures are non-fatal — history renders regardless.
        return backfillRecordings(getAgentDispositions(viewingAgentId));
      })
      .catch((e) => console.warn("[history] recording backfill skipped:", e))
      .finally(load);
    return () => window.removeEventListener("dispositions-updated", load);
  }, [viewingAgentId]);

  // Missed incoming calls live in the call ledger, not call_logs (nobody dispositioned them).
  const [missed, setMissed] = useState<MissedInboundEntry[]>([]);
  useEffect(() => {
    let cancelled = false;
    setMissed([]);
    if (!viewingAgentId) return;
    void (async () => {
      try {
        const rows = await listMissedInboundForAgent({
          data: { accessToken: await getAccessToken(), agentEmail: viewingAgentId },
        });
        if (!cancelled) setMissed(rows);
      } catch (e) {
        console.warn("[history] missed calls not loaded:", e);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [viewingAgentId]);

  const events = useMemo(
    () =>
      [...toActivityEvents(disps), ...missedToEvents(missed)].sort(
        (a, b) => +new Date(b.rawTime) - +new Date(a.rawTime),
      ),
    [disps, missed],
  );

  const channelCounts = useMemo(() => {
    const counts: Record<string, number> = { all: events.length };
    for (const c of CHANNEL_ORDER) counts[c] = events.filter((e) => e.channel === c).length;
    return counts;
  }, [events]);

  const resultCounts = useMemo(() => {
    const counts: Record<string, number> = { all: events.length };
    for (const key of OUTCOME_ORDER) {
      const label = OUTCOME_LABEL[key];
      counts[label] = events.filter((e) => e.result === label).length;
    }
    counts[MISSED_CALL_LABEL] = events.filter((e) => e.result === MISSED_CALL_LABEL).length;
    return counts;
  }, [events]);

  // Show the list in pages: drawing thousands of rows at once made the page hang on open.
  const PAGE_SIZE = 100;
  const [shown, setShown] = useState(PAGE_SIZE);
  useEffect(() => {
    setShown(PAGE_SIZE);
  }, [viewingAgentId, search, channel, result, day]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return events.filter((e) => {
      if (channel !== "all" && e.channel !== channel) return false;
      if (result !== "all" && e.result !== result) return false;
      if (day !== "all" && e.day !== day) return false;
      if (!inDateRange(e.rawTime, dateRange)) return false;
      if (dialMode === "unknown" && e.dialMode) return false;
      if (dialMode !== "all" && dialMode !== "unknown" && e.dialMode !== dialMode) return false;
      if (
        q &&
        !(
          e.debtorName.toLowerCase().includes(q) ||
          e.loanId.toLowerCase().includes(q) ||
          e.detail.toLowerCase().includes(q) ||
          e.result.toLowerCase().includes(q) ||
          e.actor.toLowerCase().includes(q)
        )
      )
        return false;
      return true;
    });
  }, [events, channel, result, day, dateRange, dialMode, search]);

  const resetFilters = () => {
    setChannel("all");
    setResult("all");
    setDay("all");
    setDialMode("all");
    setDateRange(EMPTY_RANGE);
    setSearch("");
  };

  const exportCSV = () => {
    const headers = [
      "Date",
      "Time",
      "Channel",
      "Direction",
      "Debtor",
      "Loan ID",
      "Contact",
      "Result",
      "By",
      "Detail",
      "Amount",
    ];
    const sanitize = (v: string | number) => {
      const s = String(v);
      return /^[=+\-@]/.test(s) ? `\t${s}` : s;
    };
    const esc = (v: string | number) => `"${sanitize(v).replace(/"/g, '""')}"`;
    const rows = filtered.map((e) => [
      e.date,
      e.time,
      CHANNEL_META[e.channel].label,
      e.direction,
      e.debtorName,
      e.loanId,
      e.contact,
      e.result,
      e.actor,
      e.detail,
      e.amount ?? "",
    ]);
    const csv = [headers, ...rows].map((r) => r.map(esc).join(",")).join("\n");
    const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "activity-history.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">Activity History</h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Every contact across calls, IVR and SMS — inbound and outbound.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {pickerAgents.length > 0 && (
            <Select value={viewingAgentId} onValueChange={setViewingAgentId}>
              <SelectTrigger className="h-8 w-48 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={myId}>My history</SelectItem>
                {pickerAgents
                  .filter((a) => a.id !== myId)
                  .map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.name}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          )}
          <Button size="sm" variant="outline" className="h-8 gap-1.5 text-xs" onClick={exportCSV}>
            <FileDown className="h-3.5 w-3.5" />
            Export ({filtered.length})
          </Button>
        </div>
      </div>

      {/* Channel summary chips */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        <button
          type="button"
          onClick={() => setChannel("all")}
          className={cn(
            "rounded-xl border p-3 text-left transition-all hover:border-foreground/30",
            channel === "all"
              ? "border-foreground/40 bg-muted/40 ring-1 ring-foreground/10"
              : "border-border bg-card",
          )}
        >
          <div className="text-lg font-bold tabular-nums text-foreground">{channelCounts.all}</div>
          <div className="text-[11px] font-medium text-muted-foreground">All Activity</div>
        </button>
        {CHANNEL_ORDER.map((c) => {
          const m = CHANNEL_META[c];
          return (
            <button
              key={c}
              type="button"
              onClick={() => setChannel(c)}
              className={cn(
                "rounded-xl border p-3 text-left transition-all hover:border-foreground/30",
                channel === c
                  ? "border-foreground/40 bg-muted/40 ring-1 ring-foreground/10"
                  : "border-border bg-card",
              )}
            >
              <div className="flex items-center gap-1.5">
                <m.icon className="h-3.5 w-3.5 text-muted-foreground" />
                <span className="text-lg font-bold tabular-nums text-foreground">
                  {channelCounts[c]}
                </span>
              </div>
              <div className="text-[11px] font-medium text-muted-foreground">{m.label}</div>
            </button>
          );
        })}
      </div>

      {/* Disposition filter chips */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-0.5 text-[11px] font-medium text-muted-foreground">Disposition:</span>
        <button
          type="button"
          onClick={() => setResult("all")}
          className={cn(
            "rounded-full border px-2.5 py-1 text-[11px] font-medium transition-all",
            result === "all"
              ? "border-foreground/40 bg-muted/40 text-foreground"
              : "border-border text-muted-foreground hover:border-foreground/30 hover:text-foreground",
          )}
        >
          All <span className="opacity-60">({resultCounts.all})</span>
        </button>
        {OUTCOME_ORDER.map((key) => {
          const label = OUTCOME_LABEL[key];
          const tone = OUTCOME_TONE[key] ?? "neutral";
          const active = result === label;
          return (
            <button
              key={key}
              type="button"
              onClick={() => setResult(label)}
              className={cn(
                "rounded-full border px-2.5 py-1 text-[11px] font-medium transition-all",
                active
                  ? TONE_CLS[tone]
                  : "border-border text-muted-foreground hover:border-foreground/30 hover:text-foreground",
              )}
            >
              {label} <span className="opacity-60">({resultCounts[label]})</span>
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => setResult(MISSED_CALL_LABEL)}
          className={cn(
            "rounded-full border px-2.5 py-1 text-[11px] font-medium transition-all",
            result === MISSED_CALL_LABEL
              ? TONE_CLS.negative
              : "border-border text-muted-foreground hover:border-foreground/30 hover:text-foreground",
          )}
        >
          {MISSED_CALL_LABEL}{" "}
          <span className="opacity-60">({resultCounts[MISSED_CALL_LABEL] ?? 0})</span>
        </button>
      </div>

      {/* Filter bar */}
      <Card>
        <CardHeader className="pb-3 border-b border-border">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="relative flex-1 min-w-[200px] max-w-sm">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search debtor, loan ID, note, agent…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-8 h-9 text-sm"
              />
            </div>
            <Select value={day} onValueChange={(v) => setDay(v as typeof day)}>
              <SelectTrigger className="h-9 w-[130px] text-sm">
                <SelectValue placeholder="Date" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All dates</SelectItem>
                <SelectItem value="today">Today</SelectItem>
                <SelectItem value="yesterday">Yesterday</SelectItem>
                {/* Real data goes back further than the two days the fixture covered. */}
                <SelectItem value="older">Older</SelectItem>
              </SelectContent>
            </Select>
            <DateRangeFilter value={dateRange} onChange={setDateRange} />
            {/* Splits the merged list by how each call was PLACED — Manual, Call Queue,
                Productive, Progressive. See DIAL_MODE_META for why the stored values avoid
                the words "productive"/"predictive" entirely. */}
            <Select value={dialMode} onValueChange={(v) => setDialMode(v as typeof dialMode)}>
              <SelectTrigger className="h-9 w-[150px] text-sm">
                <SelectValue placeholder="Dial type" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All dial types</SelectItem>
                {(Object.keys(DIAL_MODE_META) as DialMode[]).map((m) => (
                  <SelectItem key={m} value={m}>
                    {DIAL_MODE_META[m].label}
                  </SelectItem>
                ))}
                <SelectItem value="unknown">{UNKNOWN_DIAL_MODE_LABEL}</SelectItem>
              </SelectContent>
            </Select>
            {(channel !== "all" ||
              result !== "all" ||
              day !== "all" ||
              isRangeActive(dateRange) ||
              dialMode !== "all" ||
              search) && (
              <Button
                size="sm"
                variant="ghost"
                className="h-9 text-xs text-muted-foreground"
                onClick={resetFilters}
              >
                Clear
              </Button>
            )}
            <span className="ml-auto text-xs text-muted-foreground">
              {filtered.length} of {events.length} events
            </span>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-auto max-h-[560px]">
            <Table>
              <TableHeader className="sticky top-0 bg-card z-10">
                <TableRow>
                  <TableHead className="w-[64px]">Time</TableHead>
                  <TableHead className="w-[120px]">Channel</TableHead>
                  <TableHead>Debtor</TableHead>
                  <TableHead className="w-[70px]">Dir.</TableHead>
                  <TableHead className="w-[120px]">Result</TableHead>
                  <TableHead className="min-w-[240px]">Detail</TableHead>
                  <TableHead className="w-[110px]">By</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.length === 0 ? (
                  <TableRow>
                    <TableCell
                      colSpan={7}
                      className="text-center text-sm text-muted-foreground py-10"
                    >
                      No activity matches these filters.
                    </TableCell>
                  </TableRow>
                ) : (
                  filtered.slice(0, shown).map((e) => {
                    const m = CHANNEL_META[e.channel];
                    return (
                      <TableRow key={e.id} className="hover:bg-muted/20 align-top">
                        <TableCell className="align-top">
                          <div className="font-mono text-xs text-foreground">{e.time}</div>
                          <div className="text-[10px] text-muted-foreground">
                            {e.day === "today" ? "Today" : e.day === "yesterday" ? "Yest." : e.date}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant="outline"
                            className={cn("gap-1 text-[10px] font-medium", m.cls)}
                          >
                            <m.icon className="h-3 w-3" />
                            {m.short}
                          </Badge>
                          {/* How it was dialled, under the channel — the two are different
                              questions (who handled it vs how it was placed) and the merged
                              list gave no way to tell a manual call from a queue call. */}
                          {e.dialMode && (
                            <Badge
                              variant="outline"
                              className={cn(
                                "mt-1 block w-fit text-[9px] font-medium",
                                DIAL_MODE_META[e.dialMode].cls,
                              )}
                            >
                              {DIAL_MODE_META[e.dialMode].short}
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell>
                          <div className="font-medium text-sm text-foreground">{e.debtorName}</div>
                          <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
                            {e.loanId} · {e.contact}
                            <CopyButton value={e.contact} label="Phone number" />
                          </div>
                          {canCall && e.contact && e.channel !== "sms" ? (
                            <Button
                              size="sm"
                              variant="outline"
                              className="mt-1 h-6 gap-1 px-2 text-[11px]"
                              onClick={() =>
                                requestRedial({ phone: e.contact, name: e.debtorName })
                              }
                            >
                              <Phone className="h-3 w-3" />
                              Call
                            </Button>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          {e.direction === "outbound" ? (
                            <span className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground">
                              <ArrowUpRight className="h-3 w-3" />
                              Out
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-0.5 text-[11px] text-blue-500">
                              <ArrowDownLeft className="h-3 w-3" />
                              In
                            </span>
                          )}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline" className={cn("text-[10px]", TONE_CLS[e.tone])}>
                            {e.result}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <p className="text-xs text-foreground/80 leading-relaxed">{e.detail}</p>
                          {e.amount ? (
                            <span className="text-[11px] font-semibold text-blue-600">
                              {formatINR(e.amount)}
                            </span>
                          ) : null}
                          {e.recordingUrl ? (
                            <RecordingAudio url={e.recordingUrl} compact />
                          ) : e.providerCallId ? (
                            // The call reached the provider (so it may have connected), but
                            // no recording yet: providers publish these asynchronously, which
                            // is normal shortly after the call ends — the next Activity
                            // History load runs the backfill again.
                            <span className="mt-1 block text-[10px] text-muted-foreground">
                              Recording pending
                            </span>
                          ) : null}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">{e.actor}</TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
            {filtered.length > shown && (
              <div className="flex items-center justify-center gap-3 border-t py-3 text-xs text-muted-foreground">
                <span>Showing {shown} of {filtered.length}</span>
                <Button variant="outline" size="sm" onClick={() => setShown((n) => n + PAGE_SIZE)}>
                  Show {Math.min(PAGE_SIZE, filtered.length - shown)} more
                </Button>
              </div>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
