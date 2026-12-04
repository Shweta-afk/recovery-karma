// Incoming Calls page body, shared by /admin/incoming-calls and /manager/incoming-calls.
// Every call borrowers made to the company's numbers: answered or missed, who took it, and
// whether a missed one was called back. Data from listIncomingCalls (incoming-calls.server.ts).
import { useEffect, useMemo, useState } from "react";
import { FileSpreadsheet, Loader2, Phone, PhoneIncoming, PhoneMissed } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { DateRangeFilter } from "@/components/date-range-filter";
import { getAccessToken } from "@/lib/access-token";
import { errorText } from "@/lib/app-error";
import { todayIstKey, type DateRange } from "@/lib/date-filter";
import { downloadXlsx, reportFilename } from "@/lib/xlsx-export";
import { requestRedial } from "@/lib/redial";
import { listIncomingCalls } from "@/lib/incoming-calls.server";
import {
  INCOMING_HEADERS,
  incomingXlsxRows,
  istDateTime,
  summarise,
  type IncomingCall,
} from "@/lib/telephony/incoming-calls";

type Pill = "all" | "answered" | "waiting" | "called_back";
const PILLS: Array<{ key: Pill; label: string }> = [
  { key: "all", label: "All" },
  { key: "answered", label: "Answered" },
  { key: "waiting", label: "Missed — not reached yet" },
  { key: "called_back", label: "Missed — called back" },
];

const daysAgo = (n: number) => {
  const d = new Date(Date.parse(`${todayIstKey()}T00:00:00Z`) - n * 86_400_000);
  return d.toISOString().slice(0, 10);
};

const minutesText = (m: number) =>
  m < 60 ? `${m} min` : m < 1440 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`;

function matches(c: IncomingCall, pill: Pill, q: string) {
  if (pill === "answered" && c.result !== "answered") return false;
  if (pill === "waiting" && !(c.result === "missed" && !c.calledBackAt)) return false;
  if (pill === "called_back" && !(c.result === "missed" && c.calledBackAt)) return false;
  if (!q) return true;
  const hay =
    `${c.phone} ${c.debtorName ?? ""} ${c.loanReference ?? ""} ${c.agentName ?? ""} ${c.didNumber ?? ""}`.toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .every((w) => hay.includes(w));
}

/** `canCall`: the page's layout has the Manual Dial dock (managers), so "Call back" can dial. */
export function IncomingCallsView({ canCall }: { canCall: boolean }) {
  const [range, setRange] = useState<DateRange>({ from: daysAgo(6), to: todayIstKey() });
  const [calls, setCalls] = useState<IncomingCall[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [pill, setPill] = useState<Pill>("all");
  const [q, setQ] = useState("");

  const from = range.from || daysAgo(6);
  const to = range.to || todayIstKey();

  useEffect(() => {
    let live = true;
    setLoading(true);
    (async () => {
      try {
        const r = await listIncomingCalls({
          data: { accessToken: await getAccessToken(), from, to },
        });
        if (!live) return;
        setCalls(r.calls);
        setTruncated(r.truncated);
      } catch (e) {
        if (live) toast.error(errorText(e, "Could not load incoming calls"));
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [from, to]);

  const all = useMemo(() => calls ?? [], [calls]);
  const sum = useMemo(() => summarise(all), [all]);
  const shown = useMemo(() => all.filter((c) => matches(c, pill, q.trim())), [all, pill, q]);

  const exportXlsx = () =>
    downloadXlsx(reportFilename("incoming-calls", { from, to }), [
      { name: "Incoming calls", headers: INCOMING_HEADERS, rows: incomingXlsxRows(shown) },
    ]);

  const tile = (label: string, value: string, note?: string) => (
    <Card className="p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-2xl font-semibold">{value}</p>
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
    </Card>
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">Incoming Calls</h1>
          <p className="text-sm text-muted-foreground">
            Every call borrowers made to your numbers — answered or missed, who it rang, and whether
            a missed caller was called back.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <DateRangeFilter value={range} onChange={setRange} />
          <Button
            size="sm"
            variant="outline"
            className="gap-2"
            disabled={!shown.length}
            onClick={() => void exportXlsx()}
          >
            <FileSpreadsheet className="h-4 w-4" /> Excel
          </Button>
        </div>
      </div>

      {calls && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {tile("Incoming calls", sum.total.toLocaleString("en-IN"))}
          {tile(
            "Answered",
            sum.answered.toLocaleString("en-IN"),
            sum.total ? `${Math.round((sum.answered / sum.total) * 100)}% of calls` : undefined,
          )}
          {tile("Missed", sum.missed.toLocaleString("en-IN"))}
          {tile(
            "Missed, called back",
            sum.calledBack.toLocaleString("en-IN"),
            sum.medianCallbackMinutes != null
              ? `typically within ${minutesText(sum.medianCallbackMinutes)}`
              : undefined,
          )}
          {tile(
            "Callers still waiting",
            sum.callersWaiting.toLocaleString("en-IN"),
            "latest call missed, not called back",
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {PILLS.map((p) => (
          <Button
            key={p.key}
            size="sm"
            variant={pill === p.key ? "default" : "outline"}
            onClick={() => setPill(p.key)}
          >
            {p.label}
          </Button>
        ))}
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search number, borrower, loan ID, agent"
          className="h-9 w-72"
        />
        {calls && (
          <span className="text-xs text-muted-foreground">
            {shown.length} of {all.length}
          </span>
        )}
      </div>

      {truncated && (
        <p className="text-sm text-amber-700">
          Showing the newest 5,000 calls only — pick a shorter date range to see the rest.
        </p>
      )}

      <Card className="overflow-x-auto p-0">
        <table className="w-full min-w-[900px] text-sm">
          <thead className="border-b bg-muted/40 text-left">
            <tr>
              <th className="px-3 py-2 font-medium">When</th>
              <th className="px-3 py-2 font-medium">Caller</th>
              <th className="px-3 py-2 font-medium" title="The company number the borrower dialled">
                Number dialled
              </th>
              <th className="px-3 py-2 font-medium">Result</th>
              <th
                className="px-3 py-2 font-medium"
                title="Answered: who took it. Missed: whose phone it rang."
              >
                Taken by / rang
              </th>
              <th className="px-3 py-2 font-medium">Called back</th>
              {canCall && <th className="px-3 py-2" />}
            </tr>
          </thead>
          <tbody>
            {loading && !calls && (
              <tr>
                <td colSpan={7} className="px-3 py-8 text-center">
                  <Loader2 className="mx-auto h-5 w-5 animate-spin text-muted-foreground" />
                </td>
              </tr>
            )}
            {calls && !shown.length && (
              <tr>
                <td colSpan={7} className="px-3 py-8 text-center text-muted-foreground">
                  No incoming calls here.
                </td>
              </tr>
            )}
            {shown.map((c) => (
              <tr key={c.id} className={`border-b align-top ${loading ? "opacity-60" : ""}`}>
                <td className="px-3 py-2 whitespace-nowrap">{istDateTime(c.startedAt)}</td>
                <td className="px-3 py-2">
                  <span className="font-medium">{c.debtorName ?? "Unknown number"}</span>
                  <span className="block text-xs text-muted-foreground">
                    {c.phone}
                    {c.loanReference ? ` · ${c.loanReference}` : ""}
                  </span>
                </td>
                <td className="px-3 py-2 whitespace-nowrap">{c.didNumber ?? "—"}</td>
                <td className="px-3 py-2 whitespace-nowrap">
                  {c.result === "answered" ? (
                    <Badge variant="secondary" className="gap-1">
                      <PhoneIncoming className="h-3 w-3" /> Answered
                      {c.talkSeconds ? ` · ${Math.round(c.talkSeconds)} s` : ""}
                    </Badge>
                  ) : c.result === "missed" ? (
                    <Badge variant="destructive" className="gap-1">
                      <PhoneMissed className="h-3 w-3" /> Missed
                    </Badge>
                  ) : (
                    <Badge variant="outline">Ringing</Badge>
                  )}
                </td>
                <td className="px-3 py-2">{c.agentName ?? "—"}</td>
                <td className="px-3 py-2 whitespace-nowrap">
                  {c.result !== "missed" ? (
                    "—"
                  ) : c.calledBackAt ? (
                    <>
                      {istDateTime(c.calledBackAt)}
                      <span className="block text-xs text-muted-foreground">
                        after{" "}
                        {minutesText(
                          Math.max(
                            0,
                            Math.round(
                              (Date.parse(c.calledBackAt) - Date.parse(c.startedAt)) / 60_000,
                            ),
                          ),
                        )}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="font-medium text-red-600">Not reached yet</span>
                      {c.triesNoAnswer > 0 && c.lastTryAt && (
                        <span className="block text-xs text-muted-foreground">
                          Tried {c.triesNoAnswer}× — no answer (last {istDateTime(c.lastTryAt)})
                        </span>
                      )}
                    </>
                  )}
                </td>
                {canCall && (
                  <td className="px-3 py-2">
                    {c.result === "missed" && !c.calledBackAt && c.phone && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="gap-1"
                        onClick={() =>
                          requestRedial({ phone: c.phone, name: c.debtorName ?? undefined })
                        }
                      >
                        <Phone className="h-3.5 w-3.5" /> Call back
                      </Button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <p className="text-xs text-muted-foreground">
        "Called back" = someone at your company called that number after the missed call and the
        borrower picked up (or it was cleared on the Missed calls card). A call back nobody answered
        is shown as a try, and the caller stays on the "not called back" list. A call counts as
        answered when the calling service reports it picked up or completed.
      </p>
    </div>
  );
}
