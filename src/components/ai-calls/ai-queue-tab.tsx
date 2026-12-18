// Manager → Call Queue → AI Queue (user, 2026-12-18): the accounts the AI may call, worked by the AI
// on its own extension while the manager keeps calling from My Queue. The server runs the list
// (ai-agent/queue.server.ts), so this page may be closed. Shown only where SamvadX switched AI calls on.
import { useMemo, useState } from "react";
import { BotMessageSquare, Loader2 } from "lucide-react";
import { AiHandoffs } from "@/components/ai-calls/ai-handoffs";
import { AiCallsPanel, type AiQueue } from "@/components/call-queue/ai-calls";
import { DebtorProfile } from "@/components/debtor-profile";
import { ListPager, serverPaged, useServerPage } from "@/components/list-pager";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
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
import { QUEUE_STATUS_META } from "@/lib/call-queue/types";
import {
  fetchAllDebtorRows,
  useDebtorList,
  type DebtorQuery,
  type ListedDebtor,
} from "@/lib/debtor-page-store";
import { errorText } from "@/lib/app-error";
import { formatINR } from "@/lib/mock-debtors";
import { toast } from "sonner";

/** Most accounts one press hands over; the server refuses more (AI_QUEUE_MAX). */
const MAX_AT_ONCE = 200;

export function AiQueueTab({ queue, managerId }: { queue: AiQueue; managerId: string }) {
  const [chosen, setChosen] = useState("");
  const [whose, setWhose] = useState<"mine" | "team">("mine");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [starting, setStarting] = useState(false);
  const [profile, setProfile] = useState<ListedDebtor | null>(null);
  const portfolio = queue.portfolios.find((p) => p.id === chosen) ?? queue.portfolios[0];
  const portfolioId = portfolio?.id ?? "";
  const query = useMemo<DebtorQuery>(
    () => ({
      portfolioIds: [portfolioId],
      ...(whose === "mine" ? { agents: [managerId] } : {}),
      openOnly: true,
      excludePaid: true,
      queue: true,
    }),
    [portfolioId, whose, managerId],
  );
  const [page, setPage] = useServerPage(`${portfolioId} ${whose}`);
  const list = useDebtorList(query, page);
  const paged = serverPaged(list.rows, page, setPage, list.total);
  const state = new Map(
    queue.items
      .filter((i) => i.status === "waiting" || i.status === "calling")
      .map((i) => [i.debtorId, i.status]),
  );

  const toggle = (ids: string[], on: boolean) =>
    setPicked((was) => {
      const next = new Set(was);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  const start = async () => {
    setStarting(true);
    try {
      const ids = picked.size ? [...picked] : (await fetchAllDebtorRows(query)).map((d) => d.id);
      const free = ids.filter((id) => !state.has(id)).slice(0, MAX_AT_ONCE);
      if (!free.length) {
        toast("These accounts are already waiting for the AI.");
        return;
      }
      const who = portfolio?.isTest ? "test" : "REAL";
      if (
        !window.confirm(
          `The AI will call ${free.length} ${who} ${word(free.length)}.\n\nPortfolio: ${portfolio?.name}. Start?`,
        )
      )
        return;
      await queue.add(free);
      setPicked(new Set());
    } catch (e) {
      toast.error(errorText(e, "Could not start the AI calls"));
    } finally {
      setStarting(false);
    }
  };

  const onPage = list.rows.map((d) => d.id);
  const allPicked = onPage.length > 0 && onPage.every((id) => picked.has(id));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-muted-foreground">
          The AI calls these accounts one after another on its own extension, so yours stays free.
          Keep calling from My Queue, or close this page: the AI carries on.
        </p>
        <Button
          size="sm"
          className="gap-1.5"
          disabled={starting || !list.total}
          onClick={() => void start()}
        >
          {starting ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <BotMessageSquare className="h-3.5 w-3.5" />
          )}
          {picked.size ? `AI call ${picked.size} selected` : "Start AI calls"}
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={portfolioId}
          onValueChange={(v) => {
            setChosen(v);
            setPicked(new Set());
          }}
        >
          <SelectTrigger className="h-8 w-64 text-xs" aria-label="Portfolio">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {queue.portfolios.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name}
                {p.isTest ? " (test borrowers)" : ""}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={whose}
          onValueChange={(v) => {
            setWhose(v as "mine" | "team");
            setPicked(new Set());
          }}
        >
          <SelectTrigger className="h-8 w-44 text-xs" aria-label="Whose accounts">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="mine">My accounts</SelectItem>
            <SelectItem value="team">Whole team&apos;s</SelectItem>
          </SelectContent>
        </Select>
        <span className="text-xs text-muted-foreground">
          {list.total} {list.total === 1 ? "account" : "accounts"}
          {portfolio && !portfolio.isTest
            ? ". Real borrowers: nobody already spoken to today is called, and nobody more than twice."
            : ""}
        </span>
      </div>

      <AiCallsPanel items={queue.items} running={queue.running} onStop={() => void queue.stop()} />
      <AiHandoffs refreshKey={queue.items.map((i) => i.status).join()} />

      <Card className="overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">
                <Checkbox
                  aria-label="Select every account on this page"
                  checked={allPicked}
                  onCheckedChange={(v) => toggle(onPage, v === true)}
                />
              </TableHead>
              <TableHead>Borrower</TableHead>
              <TableHead>Phone</TableHead>
              <TableHead className="text-right">Outstanding</TableHead>
              <TableHead>Last result</TableHead>
              <TableHead className="text-right">Times called</TableHead>
              <TableHead className="text-right">AI</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.rows.map((d) => {
              const now = state.get(d.id);
              const last = QUEUE_STATUS_META[d.queueStatus] ?? QUEUE_STATUS_META.fresh;
              return (
                <TableRow key={d.id}>
                  <TableCell>
                    <Checkbox
                      aria-label={`Select ${d.name}`}
                      checked={picked.has(d.id)}
                      onCheckedChange={(v) => toggle([d.id], v === true)}
                    />
                  </TableCell>
                  <TableCell>
                    <button
                      type="button"
                      className="text-left hover:underline"
                      onClick={() => setProfile(d)}
                    >
                      <span className="block font-medium">{d.name}</span>
                      <span className="text-xs text-muted-foreground">{d.loanReference}</span>
                    </button>
                  </TableCell>
                  <TableCell className="font-mono text-xs">{d.phone}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatINR(d.loanAmount)}
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline" className={last.cls}>
                      {last.label}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{d.callCount ?? 0}</TableCell>
                  <TableCell className="text-right">
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs"
                      disabled={!!now}
                      onClick={() => void queue.add([d.id])}
                    >
                      {now === "calling" ? "On call" : now ? "Waiting" : "AI call"}
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
            {!list.rows.length && (
              <TableRow>
                <TableCell colSpan={7} className="py-8 text-center text-sm text-muted-foreground">
                  {list.loading ? "Loading…" : (list.error ?? "No accounts for the AI to call.")}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
        <ListPager paged={paged} />
      </Card>

      <Sheet open={!!profile} onOpenChange={(o) => !o && setProfile(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
          {profile && <DebtorProfile d={profile} onClose={() => setProfile(null)} />}
        </SheetContent>
      </Sheet>
    </div>
  );
}

const word = (n: number) =>
  n === 1 ? "account" : "accounts, one after another, between 8 am and 8 pm";
