// Superadmin → Calling Tracker (user, 2026-12-18): every line, queue, number and extension the
// platform has, and who holds each, on one page. Server: calling-tracker.server.ts; rules:
// telephony/calling-tracker.ts. Giving things out still happens on Numbers & Lines and each
// company's Calling tab — this page only tracks.
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { Hash, Headset, ListOrdered, Loader2, Phone, RadioTower, Settings2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { PageGuide } from "@/components/superadmin/help";
import { ExcelButton, Kpi } from "@/components/superadmin/usage-shared";
import { ListSearch, useListSearch } from "@/components/superadmin/list-search";
import { getAccessToken } from "@/lib/access-token";
import { downloadXlsx } from "@/lib/xlsx-export";
import { todayIstKey } from "@/lib/date-filter";
import {
  getCallingTracker,
  saveTrackerRanges,
  type CallingTracker,
} from "@/lib/calling-tracker.server";
import {
  describeQueueUse,
  numberState,
  rangeError,
  rangeSize,
  type ExtensionSlot,
  type TrackerNumber,
} from "@/lib/telephony/calling-tracker";

export const Route = createFileRoute("/superadmin/tracker")({
  head: () => ({ meta: [{ title: "Calling Tracker · SamvadX Platform" }] }),
  component: TrackerPage,
});

const ROLE_LABEL: Record<string, string> = {
  agent: "Agent",
  manager: "Manager",
  admin: "Admin",
  auditor: "Auditor",
};

function Pills<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (v: T) => void;
  options: Array<{ value: T; label: string }>;
}) {
  return (
    <div className="flex flex-wrap gap-1">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => onChange(o.value)}
          className={`rounded-full border px-2.5 py-0.5 text-[11px] ${
            value === o.value
              ? "border-primary bg-primary text-primary-foreground"
              : "border-border text-muted-foreground hover:text-foreground"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const FreeBadge = ({ free }: { free: boolean }) =>
  free ? (
    <Badge
      variant="outline"
      className="border-emerald-500/50 text-emerald-700 dark:text-emerald-400"
    >
      Free
    </Badge>
  ) : (
    <Badge variant="secondary">In use</Badge>
  );

function loginText(e: ExtensionSlot): string {
  if (e.oldLoginName) return `Has a login, still named for ${e.oldLoginName}`;
  return e.hasLogin ? "Created" : "Not created yet";
}

function TrackerPage() {
  const [data, setData] = useState<CallingTracker | null>(null);
  const [loading, setLoading] = useState(true);
  const [rangesOpen, setRangesOpen] = useState(false);

  const load = async () => {
    try {
      setData(await getCallingTracker({ data: { accessToken: await getAccessToken() } }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load the tracker");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const exportAll = async () => {
    if (!data) return;
    await downloadXlsx(`samvadx-calling-tracker-${todayIstKey()}.xlsx`, [
      {
        name: "Lines",
        headers: [
          "Company",
          "Calling on",
          "Most outgoing lines at once",
          "Guaranteed",
          "In use now",
          "Numbers",
          "Extensions",
          "Team queues",
        ],
        rows: [
          ...data.companyLines.map((c) => [
            c.company,
            c.enabled ? "Yes" : "No",
            c.max,
            c.reserved,
            c.activeOutbound,
            c.numbers,
            c.extensions,
            c.queues,
          ]),
          [],
          ["Lines on the trunk", "", data.lines.total],
          ["Kept for incoming calls", "", data.lines.inboundReserve],
          ["Usable for outgoing", "", data.lines.outgoing],
          ["Given to companies (sum of caps)", "", data.lines.capsGiven],
          ["Not given to any company", "", data.lines.notGiven],
        ],
      },
      {
        name: "Queues",
        headers: ["Queue", "Status", "Used by", "Outside our range"],
        rows: data.queues.map((q) => [
          q.queue,
          q.status === "free" ? "Free" : "In use",
          q.uses.map(describeQueueUse).join("; "),
          q.outOfRange ? "Yes" : "",
        ]),
      },
      {
        name: "Extensions",
        headers: [
          "Extension",
          "Status",
          "Person",
          "Role",
          "Company",
          "Calling-service login",
          "Outside our range",
        ],
        rows: data.extensions.map((e) => [
          e.ext,
          e.status === "free" ? "Free" : "In use",
          e.holder ?? "",
          e.role ? (ROLE_LABEL[e.role] ?? e.role) : "",
          e.company ?? "",
          loginText(e),
          e.outOfRange ? "Yes" : "",
        ]),
      },
      {
        name: "Numbers by company",
        headers: ["Company", "Manual Dial", "Call Queue", "Daily fresh", "AI only", "Total"],
        rows: data.numberSummary.byCompany.map((c) => [
          c.company,
          c.manual,
          c.queue,
          c.rotation,
          c.ai,
          c.total,
        ]),
      },
      {
        name: "Numbers",
        headers: ["Number", "Prefix", "Status", "Company", "Label"],
        rows: data.numbers.map((n) => [
          n.number,
          n.prefix ?? "",
          numberState(n),
          n.company ?? "",
          n.label ?? "",
        ]),
      },
    ]);
  };

  const freeQueues = data?.queues.filter((q) => !q.outOfRange && q.status === "free").length ?? 0;
  const freeExts = data?.extensions.filter((e) => !e.outOfRange && e.status === "free").length ?? 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">
              Calling Tracker
            </h1>
            <Badge variant="secondary">Superadmin</Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            Every line, queue, number and extension we have, and who is using each. To give
            something out, use{" "}
            <Link to="/superadmin/numbers" className="text-primary underline">
              Numbers &amp; Lines
            </Link>{" "}
            or the company's Calling tab.
          </p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" disabled={!data} onClick={() => setRangesOpen(true)}>
            <Settings2 className="mr-1.5 h-3.5 w-3.5" />
            Extension &amp; queue ranges
          </Button>
          <ExcelButton disabled={!data} onExport={exportAll} />
        </div>
      </div>

      <PageGuide page="tracker" />

      {loading && !data && <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}

      {data && (
        <>
          {!data.rangesSaved && (
            <Card className="border-amber-500/50">
              <CardContent className="pt-4 text-sm">
                Showing the default ranges (extensions {data.extensionRange.from}–
                {data.extensionRange.to}, queues {data.queueRange.from}–{data.queueRange.to}). Apply{" "}
                <span className="font-mono text-xs">20261218_calling_tracker_ranges.sql</span> to
                change them here.
              </CardContent>
            </Card>
          )}

          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Kpi
              icon={<RadioTower className="h-3.5 w-3.5" />}
              label="Outgoing lines not given"
              value={`${data.lines.notGiven} of ${data.lines.outgoing}`}
              sub={`${data.lines.total} on the trunk, ${data.lines.inboundReserve} kept for incoming`}
            />
            <Kpi
              icon={<ListOrdered className="h-3.5 w-3.5" />}
              label="Free queues"
              value={`${freeQueues} of ${rangeSize(data.queueRange)}`}
              sub={`Queues ${data.queueRange.from}–${data.queueRange.to}`}
            />
            <Kpi
              icon={<Phone className="h-3.5 w-3.5" />}
              label="Free numbers"
              value={`${data.numberSummary.free} of ${data.numberSummary.total}`}
              sub={
                data.numberSummary.resting
                  ? `${data.numberSummary.resting} more resting after release`
                  : `${data.numberSummary.held} given to companies`
              }
            />
            <Kpi
              icon={<Headset className="h-3.5 w-3.5" />}
              label="Free extensions"
              value={`${freeExts} of ${rangeSize(data.extensionRange)}`}
              sub={`Extensions ${data.extensionRange.from}–${data.extensionRange.to}`}
            />
          </div>

          <LinesCard data={data} />
          <QueuesCard data={data} />
          <ExtensionsCard data={data} />
          <NumbersCard data={data} />
        </>
      )}

      {data && (
        <RangesDialog
          key={rangesOpen ? "open" : "closed"}
          open={rangesOpen}
          data={data}
          onClose={() => setRangesOpen(false)}
          onSaved={() => {
            setRangesOpen(false);
            void load();
          }}
        />
      )}
    </div>
  );
}

function LinesCard({ data }: { data: CallingTracker }) {
  const l = data.lines;
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm">
          <RadioTower className="h-4 w-4 text-primary" />
          Lines
        </CardTitle>
        <p className="text-xs text-muted-foreground">
          {l.total} lines on the trunk; {l.inboundReserve} are kept for incoming calls, so{" "}
          {l.outgoing} can carry outgoing calls. Companies' caps add up to {l.capsGiven}
          {l.guaranteed ? ` (${l.guaranteed} guaranteed)` : ""}, leaving {l.notGiven} not given to
          anyone. A cap is the most a company may use at once, not lines set aside for it.
          {l.activeOutbound ? ` ${l.activeOutbound} outgoing call(s) live now.` : ""}
        </p>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="text-left text-muted-foreground">
            <tr className="border-b border-border">
              <th className="py-1.5 pr-3 font-medium">Company</th>
              <th className="py-1.5 pr-3 font-medium">Calling</th>
              <th className="py-1.5 pr-3 text-right font-medium">Most at once</th>
              <th className="py-1.5 pr-3 text-right font-medium">Guaranteed</th>
              <th className="py-1.5 pr-3 text-right font-medium">In use now</th>
              <th className="py-1.5 pr-3 text-right font-medium">Numbers</th>
              <th className="py-1.5 pr-3 text-right font-medium">Extensions</th>
              <th className="py-1.5 text-right font-medium">Team queues</th>
            </tr>
          </thead>
          <tbody>
            {data.companyLines.map((c) => (
              <tr key={c.company} className="border-b border-border/60 last:border-0">
                <td className="py-1.5 pr-3 font-medium text-foreground">{c.company}</td>
                <td className="py-1.5 pr-3">{c.enabled ? "On" : "Off"}</td>
                <td className="py-1.5 pr-3 text-right">{c.max}</td>
                <td className="py-1.5 pr-3 text-right">{c.reserved}</td>
                <td className="py-1.5 pr-3 text-right">{c.activeOutbound}</td>
                <td className="py-1.5 pr-3 text-right">{c.numbers}</td>
                <td className="py-1.5 pr-3 text-right">{c.extensions}</td>
                <td className="py-1.5 text-right">{c.queues}</td>
              </tr>
            ))}
            {!data.companyLines.length && (
              <tr>
                <td colSpan={8} className="py-3 text-muted-foreground">
                  No company has calling set up yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

type FreeFilter = "all" | "free" | "in_use";
const FREE_OPTIONS: Array<{ value: FreeFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "free", label: "Free" },
  { value: "in_use", label: "In use" },
];

function QueuesCard({ data }: { data: CallingTracker }) {
  const [filter, setFilter] = useState<FreeFilter>("all");
  const rows = data.queues.filter((q) => filter === "all" || q.status === filter);
  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-sm">
            <ListOrdered className="h-4 w-4 text-primary" />
            Queues
          </CardTitle>
          <Pills value={filter} onChange={setFilter} options={FREE_OPTIONS} />
        </div>
        <p className="text-xs text-muted-foreground">
          Each team that uses Productive Dial needs its own queue. Queues outside{" "}
          {data.queueRange.from}–{data.queueRange.to} (like incoming queues) are listed too.
        </p>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="text-left text-muted-foreground">
            <tr className="border-b border-border">
              <th className="py-1.5 pr-3 font-medium">Queue</th>
              <th className="py-1.5 pr-3 font-medium">Status</th>
              <th className="py-1.5 font-medium">Used by</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((q) => (
              <tr key={q.queue} className="border-b border-border/60 last:border-0">
                <td className="py-1.5 pr-3 font-mono">
                  {q.queue}
                  {q.outOfRange && (
                    <span className="ml-1 font-sans text-[10px] text-muted-foreground">
                      (outside range)
                    </span>
                  )}
                </td>
                <td className="py-1.5 pr-3">
                  <FreeBadge free={q.status === "free"} />
                </td>
                <td className="py-1.5">
                  {q.uses.length ? q.uses.map(describeQueueUse).join("; ") : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

function ExtensionsCard({ data }: { data: CallingTracker }) {
  const [filter, setFilter] = useState<FreeFilter>("all");
  const filtered = useMemo(
    () => data.extensions.filter((e) => filter === "all" || e.status === filter),
    [data.extensions, filter],
  );
  const { query, setQuery, shown } = useListSearch(filtered, (e) =>
    [e.ext, e.holder, e.company, e.role, e.oldLoginName].filter(Boolean).join(" "),
  );
  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-sm">
            <Headset className="h-4 w-4 text-primary" />
            Extensions
          </CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            <Pills value={filter} onChange={setFilter} options={FREE_OPTIONS} />
            <ListSearch
              query={query}
              setQuery={setQuery}
              placeholder="Extension, person, company…"
              shown={shown.length}
              total={filtered.length}
            />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          {data.extensionRange.from}–{data.extensionRange.to}. An extension is free when nobody
          holds it in SamvadX. "Still named for" means the calling service's login keeps the
          previous person's name until the extension is given to someone new.
        </p>
      </CardHeader>
      <CardContent className="max-h-[32rem] overflow-auto">
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-card text-left text-muted-foreground">
            <tr className="border-b border-border">
              <th className="py-1.5 pr-3 font-medium">Extension</th>
              <th className="py-1.5 pr-3 font-medium">Status</th>
              <th className="py-1.5 pr-3 font-medium">Person</th>
              <th className="py-1.5 pr-3 font-medium">Role</th>
              <th className="py-1.5 pr-3 font-medium">Company</th>
              <th className="py-1.5 font-medium">Calling-service login</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((e) => (
              <tr key={e.ext} className="border-b border-border/60 last:border-0">
                <td className="py-1.5 pr-3 font-mono">
                  {e.ext}
                  {e.outOfRange && (
                    <span className="ml-1 font-sans text-[10px] text-muted-foreground">
                      (outside range)
                    </span>
                  )}
                </td>
                <td className="py-1.5 pr-3">
                  <FreeBadge free={e.status === "free"} />
                </td>
                <td className="py-1.5 pr-3">
                  {e.holder ?? "—"}
                  {e.holderInactive && (
                    <span className="ml-1 text-[10px] text-amber-600">(deactivated)</span>
                  )}
                </td>
                <td className="py-1.5 pr-3">{e.role ? (ROLE_LABEL[e.role] ?? e.role) : "—"}</td>
                <td className="py-1.5 pr-3">{e.company ?? "—"}</td>
                <td className="py-1.5 text-muted-foreground">{loginText(e)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

type NumberFilter = "all" | "free" | "in_use" | "resting" | "other";
const NUMBER_OPTIONS: Array<{ value: NumberFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "free", label: "Free" },
  { value: "in_use", label: "In use" },
  { value: "resting", label: "Resting" },
  { value: "other", label: "Blocked / retired" },
];

function numberFilterOf(n: TrackerNumber): NumberFilter {
  if (n.status === "assigned" && n.company) return "in_use";
  if (n.status === "blocked" || n.status === "retired") return "other";
  return n.assignable ? "free" : "resting";
}

function NumbersCard({ data }: { data: CallingTracker }) {
  const [filter, setFilter] = useState<NumberFilter>("all");
  const filtered = useMemo(
    () => data.numbers.filter((n) => filter === "all" || numberFilterOf(n) === filter),
    [data.numbers, filter],
  );
  const { query, setQuery, shown } = useListSearch(filtered, (n) =>
    [n.number, n.prefix, n.company, n.label, numberState(n)].filter(Boolean).join(" "),
  );
  const s = data.numberSummary;
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Hash className="h-4 w-4 text-primary" />
          Numbers
        </CardTitle>
        <p className="text-xs text-muted-foreground">
          {s.total} numbers: {s.held} given to companies, {s.free} free
          {s.resting ? `, ${s.resting} resting after release` : ""}
          {s.blocked ? `, ${s.blocked} blocked` : ""}
          {s.retired ? `, ${s.retired} retired` : ""}.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="text-left text-muted-foreground">
              <tr className="border-b border-border">
                <th className="py-1.5 pr-3 font-medium">Company</th>
                <th className="py-1.5 pr-3 text-right font-medium">Manual Dial</th>
                <th className="py-1.5 pr-3 text-right font-medium">Call Queue</th>
                <th className="py-1.5 pr-3 text-right font-medium">Daily fresh</th>
                <th className="py-1.5 pr-3 text-right font-medium">AI only</th>
                <th className="py-1.5 text-right font-medium">Total</th>
              </tr>
            </thead>
            <tbody>
              {s.byCompany.map((c) => (
                <tr key={c.company} className="border-b border-border/60 last:border-0">
                  <td className="py-1.5 pr-3 font-medium text-foreground">{c.company}</td>
                  <td className="py-1.5 pr-3 text-right">{c.manual}</td>
                  <td className="py-1.5 pr-3 text-right">{c.queue}</td>
                  <td className="py-1.5 pr-3 text-right">{c.rotation}</td>
                  <td className="py-1.5 pr-3 text-right">{c.ai}</td>
                  <td className="py-1.5 text-right font-medium">{c.total}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <Pills value={filter} onChange={setFilter} options={NUMBER_OPTIONS} />
          <ListSearch
            query={query}
            setQuery={setQuery}
            placeholder="Number, prefix, company…"
            shown={shown.length}
            total={filtered.length}
          />
        </div>
        <div className="max-h-[32rem] overflow-auto">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-card text-left text-muted-foreground">
              <tr className="border-b border-border">
                <th className="py-1.5 pr-3 font-medium">Number</th>
                <th className="py-1.5 pr-3 font-medium">Prefix</th>
                <th className="py-1.5 pr-3 font-medium">Status</th>
                <th className="py-1.5 pr-3 font-medium">Company</th>
                <th className="py-1.5 font-medium">Label</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((n) => (
                <tr key={n.number} className="border-b border-border/60 last:border-0">
                  <td className="py-1.5 pr-3 font-mono">{n.number}</td>
                  <td className="py-1.5 pr-3 font-mono">{n.prefix ?? "—"}</td>
                  <td className="py-1.5 pr-3">{numberState(n)}</td>
                  <td className="py-1.5 pr-3">{n.company ?? "—"}</td>
                  <td className="py-1.5 text-muted-foreground">{n.label ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}

function RangesDialog({
  open,
  data,
  onClose,
  onSaved,
}: {
  open: boolean;
  data: CallingTracker;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [extFrom, setExtFrom] = useState(String(data.extensionRange.from));
  const [extTo, setExtTo] = useState(String(data.extensionRange.to));
  const [qFrom, setQFrom] = useState(String(data.queueRange.from));
  const [qTo, setQTo] = useState(String(data.queueRange.to));
  const [saving, setSaving] = useState(false);

  const extensions = { from: Number(extFrom), to: Number(extTo) };
  const queues = { from: Number(qFrom), to: Number(qTo) };
  const problem = rangeError(extensions, "Extensions") ?? rangeError(queues, "Queues");

  const save = async () => {
    setSaving(true);
    try {
      await saveTrackerRanges({
        data: { accessToken: await getAccessToken(), extensions, queues },
      });
      toast.success("Ranges saved");
      onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the ranges");
    } finally {
      setSaving(false);
    }
  };

  const field = (value: string, set: (v: string) => void) => (
    <Input
      value={value}
      onChange={(e) => set(e.target.value.replace(/\D/g, ""))}
      inputMode="numeric"
      className="h-8 w-24 text-xs"
    />
  );

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="text-sm">Extensions and queues we have</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground">
          The blocks the calling service has given us. When they add more, widen the range here so
          the new ones show as free.
        </p>
        <div className="space-y-3 text-xs">
          <div className="flex items-center gap-2">
            <span className="w-20">Extensions</span>
            {field(extFrom, setExtFrom)} to {field(extTo, setExtTo)}
          </div>
          <div className="flex items-center gap-2">
            <span className="w-20">Queues</span>
            {field(qFrom, setQFrom)} to {field(qTo, setQTo)}
          </div>
          {problem && <p className="text-amber-600">{problem}</p>}
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" disabled={!!problem || saving} onClick={save}>
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Save"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
