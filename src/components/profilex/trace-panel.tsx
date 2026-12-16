// The Trace tab on a debtor profile. One component for both roles — DebtorProfile is shared
// between the agent view (dashboard.debtors.tsx) and the manager view (manager.queue.tsx), so
// the role gate lives here: managers and admins get the Run buttons, agents get the same
// results read-only plus a "Request from manager" button in place of Run. That is the whole
// shape of the feature — the manager spends, the agent working the account asks for it and sees
// what came back.
import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Loader2, Search, IndianRupee, ChevronRight, Wallet, Send, Check, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { isHit, normalisePhone } from "@/lib/profilex/billing";
import { flatten } from "@/lib/profilex/flatten";
import { toast } from "sonner";
import { useAuth } from "@/lib/auth";
import { supabase } from "@/lib/supabase";
import { getProfilexSettings, getMyWallet, runProfilexTrace } from "@/lib/profilex-actions.server";
import {
  PROFILEX_SERVICES,
  priceLine,
  UAN_SOURCE_SERVICE,
  SKIP_TRACING_SERVICE,
  type ProfilexService,
} from "@/lib/profilex/catalogue";
import { latestPerUan, uanChoices } from "@/lib/profilex/uan-choice";
import {
  TRACES_UPDATED,
  getTraces,
  latestByService,
  mergeTrace,
  readEmployment,
  readPrefill,
  readUan,
  refreshTracesWhenAuthed,
  type TraceRecord,
} from "@/lib/profilex-store";
import {
  INSIGHT_FLAGS_UPDATED,
  dismissInsightRequest,
  getOpenRequest,
  markDebtorTraced,
  refreshOpenRequest,
  requestInsights,
} from "@/lib/insight-request-store";
import { CibilPanel } from "@/components/profilex/cibil-panel";
import { errorText } from "@/lib/app-error";
import { showLookupError } from "@/lib/lookup-error-toast";
import { NewTag, RecommendedTag } from "@/components/profilex/new-tag";
import { ReportView, hasReportValues } from "@/components/profilex/report-view";
import { InsightsPdfButton } from "@/components/profilex/insights-pdf-button";

// One line of a lookup's summary — the same label/value table look as the full report
// (ReportView), so the summary and the tables under it read as one document.
function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] border-b border-border/60 last:border-0 text-xs">
      <div className="bg-muted/40 px-2.5 py-1.5 font-medium text-muted-foreground">{label}</div>
      <div className="px-2.5 py-1.5 font-medium text-foreground break-words">{value ?? "—"}</div>
    </div>
  );
}

/** A short list in a lookup's summary (addresses, employers, GST registrations) as a table. */
function ListTable({
  title,
  columns,
  rows,
}: {
  title?: string;
  columns: string[];
  rows: string[][];
}) {
  if (rows.length === 0) return null;
  return (
    <div className="space-y-1 py-2 px-2.5">
      {title && <p className="text-[11px] font-semibold text-foreground">{title}</p>}
      <div className="overflow-x-auto rounded-md border border-border">
        <table className="w-full text-xs">
          <thead className="bg-muted">
            <tr>
              {columns.map((c) => (
                <th
                  key={c}
                  className="whitespace-nowrap px-2 py-1.5 text-left font-semibold text-muted-foreground"
                >
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="border-t border-border/60 even:bg-muted/20">
                {r.map((c, j) => (
                  <td key={j} className="px-2 py-1.5 align-top text-foreground">
                    {c || <span className="text-muted-foreground/50">—</span>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// flatten() moved to lib/profilex/flatten.ts so the server-side dead-account export can use it
// without importing a React component; re-exported here for existing importers.
export { flatten };

// Services with a short hand-picked summary above (ResultBody). Every other service has none,
// so its full report is shown open rather than behind a click.
const SUMMARISED = new Set([
  UAN_SOURCE_SERVICE,
  SKIP_TRACING_SERVICE,
  "mobile-to-prefill-ext",
  "phone-to-prefill",
  "get-alternate-phone",
  "mobile-to-multiple-upi",
  "mobile-to-lpg-advance",
  "get-alternate-address",
  "mobile-to-gst",
  "gst-to-contact",
  "employment-latest",
  "employment-history",
]);

/** Everything the lookup returned, as tables (ReportView). Hidden when there is nothing. */
function FullReport({ trace, label }: { trace: TraceRecord; label: string }) {
  const summarised = SUMMARISED.has(trace.serviceId);
  const [open, setOpen] = useState(!summarised);
  if (!hasReportValues(trace.response)) return null;

  return (
    <div className={cn(summarised && "mt-3 pt-3 border-t border-border/60")}>
      {summarised && (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="text-[11px] text-muted-foreground hover:text-foreground flex items-center gap-1 mb-2"
        >
          <ChevronRight className={cn("h-3 w-3 transition-transform", open && "rotate-90")} />
          {open ? "Hide" : "Show"} full report
        </button>
      )}
      {open && <ReportView response={trace.response} title={label} />}
    </div>
  );
}

/** Alternate numbers / emails / addresses, from a Phone to Prefill payload (standalone, or the
 *  vrePhoneToPrefill block of the skip-tracing bundle — same shape either way). */
function ContactRows({ block }: { block: unknown }) {
  const b = block as
    | {
        alternatePhone?: { phoneNumber?: string }[];
        email?: { email?: string }[];
        address?: unknown[];
      }
    | null
    | undefined;
  if (!b || typeof b !== "object") return null;
  const phones = (b.alternatePhone ?? []).map((p) => p.phoneNumber).filter(Boolean) as string[];
  const emails = (b.email ?? []).map((e) => e.email).filter(Boolean) as string[];
  const addresses = (b.address ?? []).length;
  return (
    <>
      <Row label="Alternate numbers" value={phones.length ? phones.join(", ") : "—"} />
      <Row label="Emails" value={emails.length ? emails.join(", ") : "—"} />
      <Row label="Addresses on file" value={addresses || "—"} />
    </>
  );
}

/** GST registrations, from a Mobile to GST payload (or the bundle's vreMobileToGst block). */
function GstRows({ block }: { block: unknown }) {
  const result = (block as { result?: { gstin?: string; legal_name?: string }[] } | null)?.result;
  if (!Array.isArray(result) || result.length === 0) return null;
  return (
    <ListTable
      title={`GST registrations (${result.length})`}
      columns={["Legal name", "GSTIN"]}
      rows={result.map((r) => [r.legal_name ?? "", r.gstin ?? ""])}
    />
  );
}

function ResultBody({ trace }: { trace: TraceRecord }) {
  if (trace.providerStatus && trace.providerStatus !== "1") {
    // Not an error: the lookup ran, and the provider (for the credit reports, the bureau) had
    // nothing for this borrower's number and name as written in the bank file.
    return (
      <p className="text-xs text-muted-foreground italic">
        No record found for this borrower&apos;s number and name. The lookup ran and was still
        billed.
      </p>
    );
  }

  if (trace.serviceId === UAN_SOURCE_SERVICE) {
    return <Row label="UAN" value={readUan(trace.response) ?? "—"} />;
  }

  if (trace.serviceId === "mobile-to-prefill-ext") {
    const prefill = readPrefill(trace.response);
    return (
      <>
        <Row label="Age" value={prefill.age ?? "—"} />
        <Row label="State" value={prefill.state ?? "—"} />
      </>
    );
  }

  const data = (trace.response as Record<string, unknown> | null)?.data as
    Record<string, unknown> | undefined;

  if (trace.serviceId === SKIP_TRACING_SERVICE) {
    // The bundle nests each source's payload under its own key. The headline facts are pulled
    // from those blocks here; everything else it returned is under "Show all fields" below.
    const block = (key: string) => data?.[key] as Record<string, unknown> | undefined;
    const empBlock = block("vreEmploymentLatest");
    const emp = empBlock ? readEmployment({ data: empBlock }) : null;
    const pan = block("vrePanAdvance");
    const father = block("vrePanToFathersName");
    const upi = block("vreMultipleUpiCheck")?.upi_id;

    // Alternate numbers come from two sources in this bundle — its own alternate-phone lookup
    // and the prefill block — so merge and de-duplicate rather than show one and hide the other.
    const prefill = block("vrePhoneToPrefill") as
      { alternatePhone?: { phoneNumber?: string }[]; email?: { email?: string }[] } | undefined;
    const phones = [
      ...((block("getAlternatePhoneNumber")?.alternate_phones as string[] | undefined) ?? []),
      ...(prefill?.alternatePhone ?? []).map((p) => p.phoneNumber ?? ""),
    ]
      // Same normalisation as the writeback, so the panel lists exactly the numbers it adds.
      .map((p) => normalisePhone(p))
      .filter((p) => /^[6-9]\d{9}$/.test(p));
    const emails = (prefill?.email ?? []).map((e) => e.email).filter(Boolean) as string[];
    const addresses = ((block("getAlternateAddress")?.addresses as unknown[] | undefined) ?? [])
      .length;

    return (
      <>
        {emp?.employer && <Row label="Employer" value={emp.employer} />}
        {block("vreMobileToUan")?.uan ? (
          <Row label="UAN" value={String(block("vreMobileToUan")!.uan)} />
        ) : null}
        {pan?.pan ? <Row label="PAN" value={String(pan.pan)} /> : null}
        {father?.father_name ? (
          <Row label="Father's name" value={String(father.father_name)} />
        ) : null}
        <Row
          label="Alternate numbers"
          value={phones.length ? [...new Set(phones)].join(", ") : "—"}
        />
        <Row label="Emails" value={emails.length ? emails.join(", ") : "—"} />
        <Row label="Addresses on file" value={addresses || "—"} />
        {Array.isArray(upi) && upi.length > 0 ? (
          <Row label="UPI IDs" value={(upi as string[]).join(", ")} />
        ) : null}
      </>
    );
  }
  if (trace.serviceId === "phone-to-prefill") return <ContactRows block={data} />;
  if (trace.serviceId === "get-alternate-phone") {
    const phones = ((data?.alternate_phones as string[] | undefined) ?? [])
      .map((p) => normalisePhone(p))
      .filter((p) => /^[6-9]\d{9}$/.test(p));
    return (
      <Row
        label="Alternate numbers"
        value={phones.length ? [...new Set(phones)].join(", ") : "—"}
      />
    );
  }
  if (trace.serviceId === "mobile-to-multiple-upi") {
    const ids = (data?.upi_id as string[] | undefined) ?? [];
    return (
      <>
        <Row label="Name on UPI" value={(data?.full_name as string) || "—"} />
        <Row label="UPI IDs" value={ids.length ? ids.join(", ") : "—"} />
      </>
    );
  }
  if (trace.serviceId === "mobile-to-lpg-advance") {
    const lpg = data?.vreConsumerIdToLpg as Record<string, unknown> | undefined;
    if (!lpg) return <p className="text-xs text-muted-foreground italic">No connection found.</p>;
    const addr = lpg.customer_address as Record<string, string | null> | undefined;
    const line = addr
      ? [
          addr.address_line1,
          addr.address_line2,
          addr.address_line3,
          addr.city,
          addr.state,
          addr.pincode,
        ]
          .filter(Boolean)
          .join(", ")
      : null;
    return (
      <>
        <Row label="Name on connection" value={(lpg.customer_name as string) || "—"} />
        <Row label="Address" value={line || "—"} />
        <Row label="Consumer no." value={(lpg.consumer_id as string) || "—"} />
      </>
    );
  }
  if (trace.serviceId === "get-alternate-address") {
    const addresses =
      (data?.addresses as
        { address_text?: string; confidence_score?: number; last_seen?: string }[] | undefined) ??
      [];
    if (addresses.length === 0)
      return <p className="text-xs text-muted-foreground italic">No addresses returned.</p>;
    return (
      <ListTable
        title={`Addresses (${addresses.length})`}
        columns={["Address", "Confidence", "Last seen"]}
        rows={addresses.map((a) => [
          a.address_text ?? "",
          a.confidence_score != null ? String(a.confidence_score) : "",
          a.last_seen ? String(a.last_seen).slice(0, 10) : "",
        ])}
      />
    );
  }
  if (trace.serviceId === "mobile-to-gst") return <GstRows block={data} />;
  if (trace.serviceId === "gst-to-contact") {
    const result = data?.result as { mobile?: string; email?: string } | undefined;
    return (
      <>
        <Row label="Business phone" value={result?.mobile || "—"} />
        <Row label="Business email" value={result?.email || "—"} />
      </>
    );
  }
  // Only the employment services have an employment shape. Anything else used to fall through
  // to here and render "Currently employed: Unknown" over data that was never about employment.
  if (trace.serviceId !== "employment-latest" && trace.serviceId !== "employment-history") {
    return null;
  }

  const emp = readEmployment(trace.response);
  if (!emp) return <p className="text-xs text-muted-foreground italic">No details returned.</p>;
  return (
    <>
      <Row
        label="Currently employed"
        value={
          emp.isEmployed === null ? (
            "Unknown"
          ) : (
            <Badge variant={emp.isEmployed ? "default" : "secondary"}>
              {emp.isEmployed ? "Yes" : "No"}
            </Badge>
          )
        }
      />
      <Row label="Employer" value={emp.employer} />
      <Row label="Joined" value={emp.dateOfJoining} />
      <Row label="Exit marked" value={emp.dateOfExit || "—"} />
      {emp.history.length > 1 && (
        <ListTable
          title="Employment history"
          columns={["Employer", "Joined", "Left", "Months"]}
          rows={emp.history.map((h) => [
            h.employer ?? "",
            h.dateOfJoining ?? "",
            h.dateOfExit || "present",
            h.months != null ? String(h.months) : "",
          ])}
        />
      )}
    </>
  );
}

export function TracePanel({ debtorId, debtorName }: { debtorId: string; debtorName: string }) {
  const { user } = useAuth();
  // CIBIL sits outside the lookups below, which have their own "Insights is off" states: it has
  // its own company switch, and renders nothing at all while that is off.
  return (
    <div className="space-y-4">
      <CibilPanel debtorId={debtorId} debtorName={debtorName} showCost={user?.role === "admin"} />
      <LookupsPanel debtorId={debtorId} debtorName={debtorName} />
    </div>
  );
}

function LookupsPanel({ debtorId, debtorName }: { debtorId: string; debtorName: string }) {
  const { user } = useAuth();
  const canRun = user?.role === "manager" || user?.role === "admin";
  // Cost is an admin concern, not a manager's. A manager deciding whether this debtor is worth
  // looking up should weigh that on the merits of the account, not haggle with a price tag
  // mid-shift — and the budget that actually constrains spend is admin-set and server-enforced
  // anyway. Admins keep the figures, since they own the budget and the rate card.
  const showCost = user?.role === "admin";

  const [, bump] = useState(0);
  const [running, setRunning] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<ProfilexService | null>(null);
  // Employment lookups: which of the borrower's UANs the confirm dialog will run on.
  const [chosenUan, setChosenUan] = useState<string | null>(null);
  // Agent side: the service whose "Request from manager" is in flight.
  const [requesting, setRequesting] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Whether the org has ProfileX switched on at all. Until this is known the Run buttons stay
  // hidden: showing a manager a button that can only throw "lookups are turned off" reads as a
  // broken feature rather than an unconfigured one.
  const [enabled, setEnabled] = useState<boolean | null>(null);
  // Which services this company's plan includes — chosen per company by a superadmin, and
  // enforced again server-side in runProfilexTrace. Only these get a Run button.
  const [allowed, setAllowed] = useState<string[]>([]);
  // This company's own prices. Without it the panel quotes the provider's list price while the
  // wallet is charged the company's — see priceLine.
  const [rateCard, setRateCard] = useState<Record<string, Record<string, number>>>({});
  // A manager's own prepaid balance — the thing that actually gates their lookups now (see
  // runProfilexTrace's wallet check). Null for anyone but a manager (admins aren't wallet-gated).
  const [walletBalance, setWalletBalance] = useState<number | null>(null);
  const isManager = user?.role === "manager";

  const rerender = useCallback(() => bump((n) => n + 1), []);

  const loadWallet = useCallback(async () => {
    if (!isManager) return;
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session) return;
      const w = await getMyWallet({ data: { accessToken: session.access_token } });
      setWalletBalance(w.balance);
    } catch {
      // Non-fatal — the Run button's own error message is the real signal if the wallet is
      // actually empty; this banner is a convenience, not the enforcement.
    }
  }, [isManager]);

  // Loaded for agents too: they get the same list of services as a manager, just with a
  // request button instead of Run, so they need to know which ones the company's plan includes.
  useEffect(() => {
    supabase.auth
      .getSession()
      .then(({ data: { session } }) =>
        session
          ? getProfilexSettings({ data: { accessToken: session.access_token } })
          : { enabled: false, enabled_services: [] as string[], rate_card: {} },
      )
      .then((s) => {
        setEnabled(s.enabled);
        setAllowed(s.enabled_services ?? []);
        setRateCard((s.rate_card as Record<string, Record<string, number>>) ?? {});
      })
      .catch(() => setEnabled(false));
    loadWallet();
  }, [loadWallet]);

  useEffect(() => {
    const stop = refreshTracesWhenAuthed(debtorId, setLoadError);
    refreshOpenRequest(debtorId).catch(() => {});
    window.addEventListener(TRACES_UPDATED, rerender);
    window.addEventListener(INSIGHT_FLAGS_UPDATED, rerender);
    return () => {
      stop();
      window.removeEventListener(TRACES_UPDATED, rerender);
      window.removeEventListener(INSIGHT_FLAGS_UPDATED, rerender);
    };
  }, [debtorId, rerender]);

  const openRequest = getOpenRequest(debtorId);

  async function sendRequest(service: ProfilexService) {
    setRequesting(service.id);
    try {
      await requestInsights(debtorId, service.label);
      toast.success("Request sent to your manager");
    } catch (e) {
      toast.error(errorText(e, "Could not send the request"));
    } finally {
      setRequesting(null);
    }
  }

  async function dismissRequest() {
    if (!openRequest) return;
    try {
      await dismissInsightRequest(debtorId, openRequest.id);
      toast.success("Request dismissed");
    } catch (e) {
      toast.error(errorText(e, "Could not dismiss the request"));
    }
  }

  // Recomputed every render rather than memoised: the store is a module-level cache, so its
  // contents change without any prop or state this component could key a useMemo on — the
  // TRACES_UPDATED listener above is what triggers the re-render. It is a handful of rows.
  const latest = latestByService(debtorId);
  // A service with a derived input (UAN, GSTIN) can only run once its source service has been
  // run on this debtor. Driven off the catalogue so a new chained service needs no change here.
  const missingSource = (service: ProfilexService): string | null => {
    const from = service.derivedFrom;
    if (!from) return null;
    const satisfied = from.sources.some((src) => {
      const data = (latest.get(src.service)?.response as Record<string, unknown> | null)?.data as
        Record<string, unknown> | undefined;
      return !!(data && src.extract(data));
    });
    return satisfied ? null : from.label;
  };
  // A UAN-taking service: every UAN this borrower's own lookups returned (first = default). The
  // server re-reads them and refuses any other, so this list is only what to offer.
  const uanOptions = (service: ProfilexService): string[] => {
    const from = service.derivedFrom;
    if (service.input !== "uan" || !from) return [];
    return uanChoices(
      from,
      from.sources.map((src) => {
        const t = latest.get(src.service);
        if (!t || t.earlierFrom) return undefined;
        return (t.response as Record<string, unknown> | null)?.data as
          Record<string, unknown> | undefined;
      }),
    );
  };
  const askToRun = (service: ProfilexService) => {
    setChosenUan(uanOptions(service)[0] ?? null);
    setConfirming(service);
  };

  // What a card shows: the newest result, or — for a UAN-taking service run on more than one of
  // the borrower's UANs — the newest result per UAN, each labelled.
  const resultsFor = (
    service: ProfilexService,
    newest: TraceRecord,
  ): { uan: string | null; trace: TraceRecord }[] => {
    if (service.input !== "uan") return [{ uan: null, trace: newest }];
    const options = uanOptions(service);
    const perUan = latestPerUan(
      getTraces(debtorId).filter((t) => t.state === "done" && t.serviceId === service.id),
      options[0] ?? null,
    );
    if (perUan.length === 0) return [{ uan: null, trace: newest }];
    // Name the UAN only when there is a choice to tell apart.
    return options.length > 1 || perUan.length > 1
      ? perUan
      : [{ uan: null, trace: perUan[0].trace }];
  };

  async function run(service: ProfilexService, uan?: string | null) {
    setConfirming(null);
    setRunning(service.id);
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session) throw new Error("Your session expired — sign in again");

      const result = await runProfilexTrace({
        data: {
          accessToken: session.access_token,
          debtorId,
          serviceId: service.id,
          ...(uan ? { uan } : {}),
        },
      });
      if (result.trace) mergeTrace(result.trace);
      // Close any open agent request on this debtor (the DB then notifies the agent).
      markDebtorTraced(debtorId).catch(() => {});
      // A cached hit cost nothing — no wallet change, no need to re-fetch.
      if (!result.cached && result.cost > 0) loadWallet();
      toast.success(
        result.cached
          ? `${service.label}: served from an earlier lookup`
          : showCost
            ? `${service.label}: ${isHit(result.trace?.provider_status ?? null) ? "found" : "not found"} · charged ₹${result.cost.toFixed(2)}`
            : `${service.label} complete`,
      );
    } catch (e) {
      showLookupError(e, `${service.label} failed`);
    } finally {
      setRunning(null);
    }
  }

  if (loadError) {
    return <p className="text-xs text-destructive">{loadError}</p>;
  }

  if (canRun && enabled === true && allowed.length === 0 && latest.size === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
        <Search className="h-8 w-8 text-muted-foreground/40" />
        <p className="text-sm font-medium text-foreground">No lookups on your plan yet</p>
        <p className="text-xs text-muted-foreground max-w-xs">
          Insights is on for your company, but no lookups have been enabled. Contact SamvadX support
          to choose which ones your company can use.
        </p>
      </div>
    );
  }

  if (canRun && enabled === false && latest.size === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
        <Search className="h-8 w-8 text-muted-foreground/40" />
        <p className="text-sm font-medium text-foreground">Insights is not switched on</p>
        <p className="text-xs text-muted-foreground max-w-xs">
          An admin can enable Insights and fund your wallet under Settings.
        </p>
      </div>
    );
  }

  // An agent only falls back to an empty state when there is nothing they could request either
  // (Insights off, or no services on the plan). Otherwise they get the service list below.
  const agentCanRequest = !canRun && enabled === true && allowed.length > 0;
  if (!canRun && latest.size === 0 && !agentCanRequest) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
        <Search className="h-8 w-8 text-muted-foreground/40" />
        <p className="text-sm font-medium text-foreground">Nothing looked up yet</p>
        <p className="text-xs text-muted-foreground max-w-xs">
          {enabled === null
            ? "Loading…"
            : `Insights isn't available for your company yet. Anything your manager looks up on ${debtorName} shows up here.`}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* One PDF with every lookup ever run on this borrower — managers and admins. */}
      {canRun && latest.size > 0 && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2">
          <p className="text-[11px] text-muted-foreground">
            Save every lookup on {debtorName} as one PDF.
          </p>
          <InsightsPdfButton
            scope={{ kind: "borrower", debtorId }}
            label="Download all (PDF)"
            title="Every lookup ever run on this borrower, in one PDF"
          />
        </div>
      )}

      {openRequest && (
        <div className="flex items-start justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs">
          <div className="min-w-0">
            <p className="font-medium text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
              <Send className="h-3.5 w-3.5" />
              {canRun
                ? `${openRequest.requestedByName ?? "An agent"} requested Insights`
                : "Requested from your manager"}
              {openRequest.note && <span className="font-normal">· {openRequest.note}</span>}
            </p>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              {new Date(openRequest.createdAt).toLocaleString("en-IN")}
              {canRun
                ? " · closes automatically when you run a lookup"
                : " · you'll get a notification when results are in"}
            </p>
          </div>
          {canRun && (
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-[11px] flex-shrink-0"
              onClick={dismissRequest}
            >
              <X className="h-3 w-3 mr-1" />
              Dismiss
            </Button>
          )}
        </div>
      )}

      {isManager && enabled === true && walletBalance !== null && (
        <div
          className={cn(
            "flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs",
            walletBalance <= 0
              ? "border-destructive/30 bg-destructive/5 text-destructive"
              : "border-border bg-muted/20 text-foreground",
          )}
        >
          <span className="flex items-center gap-1.5 font-medium">
            <Wallet className="h-3.5 w-3.5" />
            Insights wallet
          </span>
          <span className="font-semibold">
            ₹{walletBalance.toFixed(2)}
            {walletBalance <= 0 && (
              <span className="ml-1.5 font-normal">— ask an admin to top up</span>
            )}
          </span>
        </div>
      )}

      {/* CIBIL (provider "payprime") has its own card above (cibil-panel.tsx). */}
      {/* manualOnly services (e.g. DIN to Contact) have no debtor field to run against — they
          only ever appear on Admin > Insights, where an admin types the value in. */}
      {/* awaitingEndpoint services are on plans but can't be called until their path is known. */}
      {PROFILEX_SERVICES.filter(
        (service) => !service.manualOnly && !service.provider && !service.awaitingEndpoint,
      ).map((service) => {
        const trace = latest.get(service.id);
        const needsSource = missingSource(service);
        // Runnable only if Insights is on AND the company's plan includes this service. A result
        // already on file still shows after a service is removed from the plan — it was paid for.
        const onPlan = enabled === true && allowed.includes(service.id);
        const runnable = canRun && onPlan;
        // Agents see the same list, but can only ask their manager to run it.
        const requestable = !canRun && onPlan;
        if (!runnable && !requestable && !trace) return null;

        return (
          <div key={service.id} className="rounded-lg border border-border p-3">
            <div className="flex items-start justify-between gap-3 mb-2">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                  {service.label}
                  {service.isNew && <NewTag />}
                  {service.isRecommended && <RecommendedTag />}
                </p>
                <p className="text-[11px] text-muted-foreground">{service.blurb}</p>
              </div>
              {runnable && (
                <Button
                  size="sm"
                  variant={trace ? "outline" : "default"}
                  disabled={running !== null || !!needsSource}
                  onClick={() => askToRun(service)}
                  className="flex-shrink-0 h-7 text-xs"
                  title={needsSource ? `Run ${needsSource} first` : service.blurb}
                >
                  {running === service.id ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : trace ? (
                    "Re-run"
                  ) : (
                    "Run"
                  )}
                </Button>
              )}
              {requestable && (
                <Button
                  size="sm"
                  variant={openRequest ? "outline" : trace ? "outline" : "default"}
                  disabled={requesting !== null || !!openRequest}
                  onClick={() => sendRequest(service)}
                  className="flex-shrink-0 h-7 text-xs"
                  title={
                    openRequest ? "Already requested — waiting on your manager" : service.blurb
                  }
                >
                  {requesting === service.id ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : openRequest ? (
                    <>
                      <Check className="h-3 w-3 mr-1" />
                      Requested
                    </>
                  ) : (
                    "Request to manager"
                  )}
                </Button>
              )}
            </div>

            {runnable && (needsSource || showCost) && (
              <p className="text-[10px] text-muted-foreground flex items-center gap-1 mb-2">
                {!needsSource && <IndianRupee className="h-3 w-3" />}
                {needsSource ? `Run ${needsSource} first` : priceLine(service, rateCard)}
              </p>
            )}

            {trace
              ? resultsFor(service, trace).map(({ uan, trace }) => (
                  <div key={trace.id} className="mt-2 first:mt-0">
                    {uan && (
                      <p className="text-[11px] font-medium text-foreground mb-1">
                        UAN used: {uan}
                      </p>
                    )}
                    {/* Bordered only when the summary has rows — a bare "No record found" line stays plain. */}
                    <div className="overflow-hidden has-[>div]:rounded-md has-[>div]:border has-[>div]:border-border">
                      <ResultBody trace={trace} />
                    </div>
                    <FullReport trace={trace} label={service.label} />
                    <div className="flex items-center justify-between gap-2 mt-2">
                      <p className="text-[10px] text-muted-foreground">
                        {new Date(trace.createdAt).toLocaleString("en-IN")}
                        {trace.earlierFrom
                          ? ` · from the earlier upload "${trace.earlierFrom}"`
                          : showCost && trace.billable && ` · ₹${trace.cost.toFixed(2)}`}
                      </p>
                      {/* Admins can save any single lookup as a PDF (not one from an earlier upload:
                          the PDF reads this borrower row's own lookups). */}
                      {user?.role === "admin" && !trace.earlierFrom && (
                        <InsightsPdfButton
                          scope={{ kind: "borrower", debtorId, traceId: trace.id }}
                          label="PDF"
                        />
                      )}
                    </div>
                  </div>
                ))
              : (runnable || requestable) && (
                  <p className="text-xs text-muted-foreground italic">Not looked up yet.</p>
                )}
          </div>
        );
      })}

      <AlertDialog open={!!confirming} onOpenChange={(o) => !o && setConfirming(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Run {confirming?.label}?</AlertDialogTitle>
            <AlertDialogDescription>
              This looks up {debtorName}'s number with the data provider.
              {showCost &&
                confirming &&
                ` Costs ${priceLine(confirming, rateCard)}, charged even when nothing is found.`}
              {latest.has(confirming?.id ?? "") &&
                " A recent result is already stored — if it is still within the cache window this will be served free."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {confirming && uanOptions(confirming).length > 1 && (
            <fieldset className="space-y-1.5">
              <legend className="text-xs font-semibold text-foreground mb-1">Which UAN?</legend>
              <p className="text-[11px] text-muted-foreground mb-1">
                {debtorName}'s Mobile to UAN lookup returned more than one. Each UAN is a separate
                lookup.
              </p>
              {uanOptions(confirming).map((u, i) => (
                <label key={u} className="flex items-center gap-2 text-xs cursor-pointer">
                  <input
                    type="radio"
                    name="which-uan"
                    value={u}
                    checked={chosenUan === u}
                    onChange={() => setChosenUan(u)}
                  />
                  <span className="font-mono">{u}</span>
                  {i === 0 && <span className="text-muted-foreground">(first listed)</span>}
                </label>
              ))}
            </fieldset>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() =>
                confirming &&
                run(confirming, uanOptions(confirming).length > 1 ? chosenUan : undefined)
              }
            >
              Run lookup
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
