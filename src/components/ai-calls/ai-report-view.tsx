// The AI Report (2026-12-18): the AI's own calls and results, and what agents did with those
// borrowers afterwards. Agents' and managers' other reports leave AI calls out. Rules: report.ts.
import { useEffect, useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { DateRangeFilter } from "@/components/date-range-filter";
import { Tile } from "@/components/ai-calls/ai-test-view";
import { aiCallTime, aiResultLabel } from "@/components/ai-calls/ai-words";
import { getAiReport } from "@/lib/ai-handoff-actions.server";
import type { AiReport, BorrowerRow } from "@/lib/ai-agent/report";
import { AI_CALL_GROUPS, aiCallGroup, type AiCallGroup } from "@/lib/ai-agent/live-rules";
import { cn } from "@/lib/utils";
import { getAccessToken } from "@/lib/access-token";
import { errorText } from "@/lib/app-error";
import { OUTCOME_META, type CallOutcome } from "@/lib/call-queue/types";
import { todayIstKey, type DateRange } from "@/lib/date-filter";
import { formatINR } from "@/lib/mock-debtors";
import { downloadXlsx, reportFilename } from "@/lib/xlsx-export";

/** A result word is either a call status or the AI's own outcome. */
const label = (result: string) => aiResultLabel("connected", result);
const NOT_ANSWERED = new Set(["requested", "placed", "no_answer", "busy", "failed", "error"]);
const groupOf = (result: string) => aiCallGroup(!NOT_ANSWERED.has(result), result);
const groupLabel = (g: AiCallGroup) => AI_CALL_GROUPS.find(([k]) => k === g)![1];
const agentLabel = (o: string | null) => (o ? (OUTCOME_META[o as CallOutcome]?.label ?? o) : "");

export function AiReportView() {
  const [range, setRange] = useState<DateRange>(() => {
    const today = todayIstKey();
    return { from: `${today.slice(0, 8)}01`, to: today };
  });
  const [report, setReport] = useState<AiReport | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const to = range.to || todayIstKey();
  const from = range.from || "2026-12-01"; // the first AI calls
  useEffect(() => {
    let gone = false;
    setReport(null);
    setFailed(null);
    void (async () => {
      try {
        const r = await getAiReport({ data: { accessToken: await getAccessToken(), from, to } });
        if (!gone) setReport(r);
      } catch (e) {
        if (!gone) setFailed(errorText(e, "Could not load the AI report."));
      }
    })();
    return () => {
      gone = true;
    };
  }, [from, to]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">AI Report</h1>
          <p className="text-sm text-muted-foreground">
            AI calls only. They are not counted in any agent&apos;s or manager&apos;s calls,
            contacts or promises.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <DateRangeFilter value={range} onChange={setRange} />
          <Button
            size="sm"
            variant="outline"
            disabled={!report?.calls}
            onClick={() =>
              report &&
              void excel(report, { from, to }).catch((e) =>
                toast.error(errorText(e, "Could not make the Excel file.")),
              )
            }
          >
            <Download className="mr-1 h-4 w-4" /> Excel
          </Button>
        </div>
      </div>
      {failed ? (
        <p className="text-sm text-destructive">{failed}</p>
      ) : !report ? (
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      ) : !report.calls ? (
        <p className="text-sm text-muted-foreground">No AI calls in these dates.</p>
      ) : (
        <Body r={report} />
      )}
    </div>
  );
}

function Body({ r }: { r: AiReport }) {
  const [group, setGroup] = useState<AiCallGroup | null>(null);
  const callsIn = (g: AiCallGroup) =>
    r.results.filter((x) => groupOf(x.result) === g).reduce((n, x) => n + x.calls, 0);
  const borrowers = group ? r.borrowers.filter((b) => groupOf(b.aiResult) === group) : r.borrowers;
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile label="AI calls" value={String(r.calls)} note={`${r.minutes} minutes`} />
        <Tile
          label="Conversations"
          value={String(callsIn("talked"))}
          note={`${callsIn("no_talk")} more picked up, ${callsIn("voicemail")} voicemail, ${callsIn("no_answer")} no answer`}
        />
        <Tile
          label="Promises"
          value={String(r.promises)}
          note={`${formatINR(r.promised)} promised`}
        />
        <Tile
          label="Asked for settlement"
          value={String(r.settlementAsked)}
          note="borrowers, on an AI call"
        />
        <Tile
          label="Given to agents"
          value={String(r.given)}
          note={`${r.waiting} still waiting for one`}
        />
        <Tile
          label="Collected by the AI alone"
          value={formatINR(r.collectedByAi)}
          note="Paid with no agent speaking to them after"
        />
        <Tile
          label="Started by AI, closed by an agent"
          value={formatINR(r.collectedWithAgent)}
          note="Paid after an agent spoke to them"
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="How the calls went">
          <TableHeader>
            <TableRow>
              <TableHead>Result</TableHead>
              <TableHead className="text-right">Calls</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {r.results.map((x) => (
              <TableRow key={x.result}>
                <TableCell>{label(x.result)}</TableCell>
                <TableCell className="text-right">{x.calls}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Section>
        <Section title="Agents after the AI">
          <TableHeader>
            <TableRow>
              <TableHead>Agent</TableHead>
              <TableHead className="text-right">Received</TableHead>
              <TableHead className="text-right">Spoke to</TableHead>
              <TableHead className="text-right">Agreed</TableHead>
              <TableHead className="text-right">Collected</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {r.agents.map((a) => (
              <TableRow key={a.agentId}>
                <TableCell>{a.name}</TableCell>
                <TableCell className="text-right">{a.received}</TableCell>
                <TableCell className="text-right">{a.spokeTo}</TableCell>
                <TableCell className="text-right">{a.agreed}</TableCell>
                <TableCell className="text-right">{formatINR(a.collected)}</TableCell>
              </TableRow>
            ))}
            {!r.agents.length && (
              <TableRow>
                <TableCell colSpan={5} className="text-muted-foreground">
                  No agent has taken over yet.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Section>
      </div>

      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter borrowers">
        {([[null, "All"], ...AI_CALL_GROUPS] as [AiCallGroup | null, string][]).map(([g, name]) => (
          <button
            key={name}
            type="button"
            aria-pressed={group === g}
            onClick={() => setGroup(g)}
            className={cn(
              "rounded-full border px-2.5 py-0.5 text-xs font-medium",
              group === g
                ? "border-foreground bg-foreground text-background"
                : "border-border bg-muted/40 text-muted-foreground hover:text-foreground",
            )}
          >
            {name}{" "}
            <span className="opacity-60">
              {g ? r.borrowers.filter((b) => groupOf(b.aiResult) === g).length : r.borrowers.length}
            </span>
          </button>
        ))}
      </div>
      <Section title={`Borrowers (${borrowers.length})`}>
        <TableHeader>
          <TableRow>
            <TableHead>Borrower</TableHead>
            <TableHead>AI call</TableHead>
            <TableHead>Agent</TableHead>
            <TableHead className="text-right">Collected</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {borrowers.slice(0, 200).map((b) => (
            <TableRow key={b.debtorId} className="align-top">
              <TableCell>
                <p className="font-medium">{b.name}</p>
                <p className="text-xs text-muted-foreground">{b.loan}</p>
              </TableCell>
              <TableCell className="max-w-md">
                <p>
                  {label(b.aiResult)}
                  <span className="text-xs text-muted-foreground">
                    {" "}
                    · {aiCallTime(b.lastAiCall)}
                  </span>
                </p>
                {b.summary && <p className="text-xs text-muted-foreground">{b.summary}</p>}
              </TableCell>
              <TableCell>
                {b.agentSpoke ?? b.givenTo ?? "—"}
                <p className="text-xs text-muted-foreground">
                  {b.agentSpoke ? agentLabel(b.agentResult) : b.givenTo ? "Not spoken yet" : ""}
                </p>
              </TableCell>
              <TableCell className="text-right">{collected(b)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Section>
      {borrowers.length > 200 && (
        <p className="text-xs text-muted-foreground">Latest 200 shown. The Excel has them all.</p>
      )}
    </>
  );
}

const collected = (b: BorrowerRow) =>
  b.collectedByAi + b.collectedWithAgent ? formatINR(b.collectedByAi + b.collectedWithAgent) : "—";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card className="p-4">
      <h2 className="mb-2 font-semibold">{title}</h2>
      <Table>{children}</Table>
    </Card>
  );
}

async function excel(r: AiReport, range: { from: string; to: string }): Promise<void> {
  await downloadXlsx(reportFilename("AI-report", range), [
    {
      name: "Summary",
      headers: ["Measure", "Value"],
      rows: [
        ["AI calls", r.calls],
        ...AI_CALL_GROUPS.map(([g, name]) => [
          name,
          r.results.filter((x) => groupOf(x.result) === g).reduce((n, x) => n + x.calls, 0),
        ]),
        ["AI minutes", r.minutes],
        ["Promises", r.promises],
        ["Amount promised", r.promised],
        ["Borrowers who asked for a settlement", r.settlementAsked],
        ["Given to agents", r.given],
        ["Waiting for an agent", r.waiting],
        ["Collected by the AI alone", r.collectedByAi],
        ["Started by AI, closed by an agent", r.collectedWithAgent],
        ...r.results.map((x) => [`Result: ${label(x.result)}`, x.calls]),
        ...r.languages.map((x) => [`Calls started in ${x.language}`, x.calls]),
      ],
    },
    {
      name: "Agents after the AI",
      headers: ["Agent", "Accounts received", "Spoke to", "Agreed", "Collected"],
      rows: r.agents.map((a) => [a.name, a.received, a.spokeTo, a.agreed, a.collected]),
    },
    {
      name: "Borrowers",
      headers: [
        "Borrower",
        "Loan ID",
        "AI calls",
        "Last AI call",
        "What happened",
        "AI result",
        "Asked for settlement",
        "AI summary",
        "Given to",
        "Given on",
        "Agent who spoke to them",
        "Agent's result",
        "Collected by AI alone",
        "Collected after an agent",
      ],
      rows: r.borrowers.map((b) => [
        b.name,
        b.loan,
        b.aiCalls,
        aiCallTime(b.lastAiCall),
        groupLabel(groupOf(b.aiResult)),
        label(b.aiResult),
        b.askedSettlement ? "Yes" : "No",
        b.summary,
        b.givenTo,
        b.givenAt && aiCallTime(b.givenAt),
        b.agentSpoke,
        agentLabel(b.agentResult),
        b.collectedByAi,
        b.collectedWithAgent,
      ]),
    },
  ]);
}
