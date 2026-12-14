// Making and sending one company's invoices — used on Superadmin → Invoices (after picking the
// company) and on a company's Billing tab. Laid out so nothing needs a long scroll:
//
//   Bill to       — everything the company filled in (Admin → Settings), editable here too
//   New invoice   — one tab per kind: Setup · Insights · Monthly · Calls. Each has
//                   Preview (the real invoice, nothing saved) and Issue. Issuing opens Send.
//   Issued        — the company's invoices with Sent / Viewed, Send, payments and credit notes
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CalendarDays,
  CheckCircle2,
  Eye,
  FileText,
  Loader2,
  Pencil,
  Phone,
  RotateCcw,
  Save,
  Search,
  Settings2,
  AlertTriangle,
  FileDown,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { getAccessToken } from "@/lib/access-token";
import {
  gstBreakdown,
  stateName,
  monthLabel,
  monthlyInvoiceLines,
  callingInvoiceLines,
  billingPeriodProblem,
  monthRange,
  callingItems,
  extraDids,
  MAX_DIDS_PER_AGENT,
  type CallingCounts,
  type CallingPrices,
  EMPTY_PRICE_LIST,
  SETUP_LINE_ITEMS,
  setupLine,
  setupPackage,
  type InvoiceRecord,
  type PriceList,
  TOPUP_PART_LABEL,
  type TopupPart,
} from "@/lib/invoice-math";
import {
  createInvoice,
  getBillingProfile,
  getCompanyBilling,
  saveCompanyBilling,
  type BillingProfile,
  type InvoiceWithBalance,
  type UninvoicedTopup,
} from "@/lib/invoice-actions.server";
import {
  EMPTY_COMPANY_DETAILS,
  checkCompanyDetails,
  fullAddress,
  type CompanyDetails,
} from "@/lib/company-details";
import { todayIstKey } from "@/lib/date-filter";
import { istDayKey } from "@/lib/monthly-trend";
import { CompanyDetailsForm } from "@/components/company-details-form";
import { InvoiceTable } from "./invoice-list";
import {
  formatIsoDate,
  formatRupees,
  InvoiceDocument,
  PrintNow,
  proformaFileTitle,
} from "./invoice-document";
import { CompanyPriceListCard } from "./company-price-list-card";
import { InvoicePreviewDialog } from "./invoice-preview-dialog";
import { SendInvoiceDialog } from "./send-invoice-dialog";
import { IncludedItemsEditor } from "./included-items-editor";

/** The current IST month and the three before it — the months a monthly invoice is usually for. */
function recentMonths(): string[] {
  const [y, m] = todayIstKey().split("-").map(Number);
  return [0, 1, 2, 3].map((back) => {
    const d = new Date(Date.UTC(y, m - 1 - back, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  });
}

/** The setup form starts from the price list: its total and what it includes (or the standard
 *  list of items when nothing is saved yet). */
const setupFrom = (prices: PriceList) => {
  const pkg = setupPackage(prices.setupLines);
  return {
    amount: pkg.amount > 0 ? String(pkg.amount) : "",
    items: pkg.includes.length ? pkg.includes : [...SETUP_LINE_ITEMS],
  };
};

/** What "Issue" sends to createInvoice for each kind (and "Preview" with preview: true). */
type Draft =
  | {
      kind: "insights_topup";
      walletLedgerId: string;
      chargedOn: string;
      amount: number;
      part: TopupPart;
      extraCredit?: number;
    }
  | { kind: "setup"; lines: { description: string; amount: number }[]; chargedOn: string }
  | {
      kind: "monthly";
      periodMonth: string;
      lines: { description: string; amount: number; quantity?: number; rate?: number }[];
    }
  | {
      kind: "calling";
      periodMonth: string;
      periodFrom: string;
      periodTo: string;
      lines: { description: string; amount: number; quantity?: number; rate?: number }[];
    };

const NO_COUNTS: CallingCounts = {
  agents: 0,
  admins: 0,
  managers: 0,
  storageGb: 0,
  numbers: 0,
  freshNumbers: 0,
};
type CallingForm = Record<keyof CallingCounts, { qty: string; rate: string }>;
const callingFormFrom = (
  counts: CallingCounts,
  prices: CallingPrices,
  managersCall: boolean,
): CallingForm =>
  Object.fromEntries(
    callingItems(managersCall).map((i) => [
      i.key,
      {
        // The DIDs line bills only numbers beyond those the agent seats include.
        qty: String(
          i.key === "numbers"
            ? extraDids(
                counts.numbers,
                counts.agents,
                prices.didsPerAgent,
                counts.managers,
                prices.didsPerManager,
                managersCall,
              )
            : counts[i.key],
        ),
        rate: prices[i.price] ? String(prices[i.price]) : "",
      },
    ]),
  ) as CallingForm;

export function CompanyInvoicesCard({
  clientId,
  showPriceList = true,
}: {
  clientId: string;
  /** The company's Billing tab shows its price list above; the Invoices page links to it. */
  showPriceList?: boolean;
}) {
  const [loading, setLoading] = useState(true);
  const [supplier, setSupplier] = useState<BillingProfile | null>(null);
  const [details, setDetails] = useState<CompanyDetails>(EMPTY_COMPANY_DETAILS);
  const [companyName, setCompanyName] = useState("");
  const [adminEmails, setAdminEmails] = useState<string[]>([]);
  const [invoices, setInvoices] = useState<InvoiceWithBalance[]>([]);
  const [topups, setTopups] = useState<UninvoicedTopup[]>([]);
  const [priceList, setPriceList] = useState<PriceList>(EMPTY_PRICE_LIST);
  const [activeAgents, setActiveAgents] = useState(0);
  const [callingCounts, setCallingCounts] = useState<CallingCounts>(NO_COUNTS);
  const [callingMonth, setCallingMonth] = useState(() => recentMonths()[1]);
  // The dates the invoice covers — the whole month unless changed (e.g. started mid-month).
  const [callingFrom, setCallingFrom] = useState(() => monthRange(recentMonths()[1]).from);
  const [callingTo, setCallingTo] = useState(() => monthRange(recentMonths()[1]).to);
  const pickCallingMonth = (m: string) => {
    setCallingMonth(m);
    setCallingFrom(monthRange(m).from);
    setCallingTo(monthRange(m).to);
  };
  const [callingForm, setCallingForm] = useState<CallingForm>(() =>
    callingFormFrom(NO_COUNTS, EMPTY_PRICE_LIST.calling, false),
  );
  // The company's "Managers can call" switch; the invoice can be set the other way for one month.
  const [companyManagersCall, setCompanyManagersCall] = useState(false);
  const [managersCall, setManagersCall] = useState(false);
  /** DIDs included per agent seat on this invoice (starts from the price list). */
  const [didsPerAgent, setDidsPerAgent] = useState("0");
  /** DIDs included per manager seat on this invoice — counted only when managers call. */
  const [didsPerManager, setDidsPerManager] = useState("0");
  const items = useMemo(() => callingItems(managersCall), [managersCall]);

  const [editing, setEditing] = useState(false);
  const [draftDetails, setDraftDetails] = useState<CompanyDetails>(EMPTY_COMPANY_DETAILS);
  const [triedSave, setTriedSave] = useState(false);
  const [savingDetails, setSavingDetails] = useState(false);

  const months = useMemo(recentMonths, []);
  // Default to last month: a monthly fee is normally billed once the month is over.
  const [month, setMonth] = useState(() => recentMonths()[1]);
  const [seats, setSeats] = useState("");
  const [setupAmount, setSetupAmount] = useState("");
  const [setupItems, setSetupItems] = useState<string[]>([...SETUP_LINE_ITEMS]);
  // When the setup fee was actually charged — nothing in the app records it, so it is typed in.
  const [setupChargedOn, setSetupChargedOn] = useState("");
  const resetSetup = (prices: PriceList) => {
    const s = setupFrom(prices);
    setSetupAmount(s.amount);
    setSetupItems(s.items);
    setSetupChargedOn("");
  };
  // Recharge date per top-up, prefilled from the top-up itself; the superadmin may correct it.
  const [topupChargedOn, setTopupChargedOn] = useState<Record<string, string>>({});
  // Edited invoice amounts per recharge; unset = the suggested amount (recharge − taken back).
  const [topupAmount, setTopupAmount] = useState<Record<string, string>>({});
  // Recharge invoices: free credit given on top, printed on the invoice as not charged.
  const [topupExtra, setTopupExtra] = useState<Record<string, string>>({});
  const [topupPart, setTopupPart] = useState<Record<string, TopupPart>>({});
  const today = todayIstKey();

  const [busy, setBusy] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ draft: Draft; invoice: InvoiceRecord } | null>(null);
  const [proforma, setProforma] = useState<InvoiceRecord | null>(null);
  const [sendFor, setSendFor] = useState<InvoiceRecord | null>(null);

  const load = useCallback(async () => {
    try {
      const accessToken = await getAccessToken();
      const [profile, company] = await Promise.all([
        getBillingProfile({ data: { accessToken } }),
        getCompanyBilling({ data: { accessToken, clientId } }),
      ]);
      setSupplier(profile);
      setDetails(company.details);
      setDraftDetails(company.details);
      setCompanyName(company.companyName);
      setAdminEmails(company.adminEmails);
      setInvoices(company.invoices);
      setTopups(company.uninvoicedTopups);
      setPriceList(company.priceList);
      setActiveAgents(company.activeAgents);
      setCallingCounts(company.callingCounts);
      setCompanyManagersCall(company.managersCall);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load invoices");
    } finally {
      setLoading(false);
    }
  }, [clientId]);

  useEffect(() => {
    setLoading(true);
    setEditing(false);
    void load();
  }, [load]);
  useEffect(() => resetSetup(priceList), [priceList]);
  useEffect(() => setSeats(String(activeAgents)), [activeAgents]);
  const resetCalling = useCallback(() => {
    setManagersCall(companyManagersCall);
    setDidsPerAgent(String(priceList.calling.didsPerAgent || 0));
    setDidsPerManager(String(priceList.calling.didsPerManager || 0));
    setCallingForm(callingFormFrom(callingCounts, priceList.calling, companyManagersCall));
  }, [callingCounts, priceList, companyManagersCall]);
  /** Switch which manager price applies; the manager row's price follows the price list. */
  const pickManagersCall = (on: boolean) => {
    setManagersCall(on);
    const price = priceList.calling[on ? "managerCallingSeat" : "managerReportsSeat"];
    setCallingForm((f) => ({
      ...f,
      managers: { ...f.managers, rate: price ? String(price) : "" },
    }));
  };
  useEffect(resetCalling, [resetCalling]);
  const perAgentNum = Math.max(0, Math.floor(Number(didsPerAgent) || 0));
  const perManagerNum = Math.max(0, Math.floor(Number(didsPerManager) || 0));
  const agentsQtyStr = callingForm.agents?.qty ?? "0";
  const managersQtyStr = callingForm.managers?.qty ?? "0";
  /** Seats, DIDs per seat or the managers switch changed: the extra DIDs follow (the field
   *  stays editable afterwards). */
  useEffect(() => {
    setCallingForm((f) => {
      const qty = String(
        extraDids(
          callingCounts.numbers,
          Number(agentsQtyStr) || 0,
          perAgentNum,
          Number(managersQtyStr) || 0,
          perManagerNum,
          managersCall,
        ),
      );
      return f.numbers && f.numbers.qty !== qty ? { ...f, numbers: { ...f.numbers, qty } } : f;
    });
  }, [
    callingCounts.numbers,
    agentsQtyStr,
    managersQtyStr,
    perAgentNum,
    perManagerNum,
    managersCall,
  ]);
  const badDids = (v: string) =>
    !Number.isInteger(Number(v)) || Number(v) < 0 || Number(v) > MAX_DIDS_PER_AGENT;
  const didsPerAgentProblem =
    badDids(didsPerAgent) || (managersCall && badDids(didsPerManager))
      ? `DIDs per seat must be a whole number from 0 to ${MAX_DIDS_PER_AGENT}`
      : null;

  // ONE charged line — the total — with what it includes listed under it (no per-item prices).
  const setupTotal = Number(setupAmount) || 0;
  const setupCharged = setupTotal > 0 ? [setupLine(setupTotal, setupItems)] : [];
  const monthlyLines = useMemo(
    () => monthlyInvoiceLines(priceList, month, Math.max(0, Math.floor(Number(seats) || 0))),
    [priceList, month, seats],
  );
  const billedMonthsOf = useCallback(
    (kind: "monthly" | "calling") =>
      new Set(
        invoices
          .filter((i) => i.kind === kind && i.status !== "cancelled" && i.periodMonth)
          .map((i) => i.periodMonth as string),
      ),
    [invoices],
  );
  const billedMonths = useMemo(() => billedMonthsOf("monthly"), [billedMonthsOf]);
  const billedCallingMonths = useMemo(() => billedMonthsOf("calling"), [billedMonthsOf]);
  const callingLines = useMemo(() => {
    const num = (v: string) => Math.max(0, Number(v) || 0);
    const counts = Object.fromEntries(
      items.map((i) => [i.key, num(callingForm[i.key].qty)]),
    ) as unknown as CallingCounts;
    const prices = {
      ...EMPTY_PRICE_LIST.calling,
      ...Object.fromEntries(items.map((i) => [i.price, num(callingForm[i.key].rate)])),
    } as CallingPrices;
    if (billingPeriodProblem(callingFrom, callingTo)) return [];
    return callingInvoiceLines(
      prices,
      callingMonth,
      counts,
      { from: callingFrom, to: callingTo },
      managersCall,
      { perAgent: perAgentNum, perManager: perManagerNum },
    );
  }, [
    callingForm,
    callingMonth,
    callingFrom,
    callingTo,
    items,
    managersCall,
    perAgentNum,
    perManagerNum,
  ]);
  const callingPeriodProblem = billingPeriodProblem(callingFrom, callingTo);

  const check = checkCompanyDetails(details);
  const detailsComplete = check.missing.length === 0 && !Object.keys(check.invalid).length;
  // No GSTIN is fine: invoices are then Bills of Supply with no GST.
  const supplierReady = !!(supplier?.legalName && supplier.address && supplier.stateCode);
  // What issuing actually needs (createInvoice); the rest is wanted, and flagged, but not blocking.
  const recipientReady = !!(details.legalName && details.address && details.stateCode);
  const canIssue = supplierReady && recipientReady;

  const gstHint =
    supplier && !supplier.gstin
      ? "SamvadX has no GSTIN yet → Bill of Supply, no GST charged"
      : supplier?.stateCode && details.stateCode
        ? gstBreakdown(100, supplier.stateCode, details.stateCode).intraState
          ? "Same state as SamvadX → 9% CGST + 9% SGST"
          : "Different state from SamvadX → 18% IGST"
        : null;

  const saveDetails = async () => {
    setTriedSave(true);
    setSavingDetails(true);
    try {
      await saveCompanyBilling({
        data: { accessToken: await getAccessToken(), clientId, details: draftDetails },
      });
      toast.success("Company details saved");
      setEditing(false);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save company details");
    } finally {
      setSavingDetails(false);
    }
  };

  /** Preview first: the real invoice from the server, nothing saved. */
  const openPreview = async (draft: Draft) => {
    setBusy(`preview:${draft.kind}`);
    try {
      const invoice = await createInvoice({
        data: { accessToken: await getAccessToken(), clientId, ...draft, preview: true },
      });
      setPreview({ draft, invoice });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not build the preview");
    } finally {
      setBusy(null);
    }
  };

  /** Pro forma: the same invoice as Preview (nothing saved, no number used), downloaded as a
   *  PDF to share before the price is agreed. */
  const downloadProforma = async (draft: Draft) => {
    setBusy(`proforma:${draft.kind}`);
    try {
      const invoice = await createInvoice({
        data: { accessToken: await getAccessToken(), clientId, ...draft, preview: true },
      });
      setProforma(invoice);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not build the pro forma invoice");
    } finally {
      setBusy(null);
    }
  };

  const issue = async (draft: Draft) => {
    setBusy(`issue:${draft.kind}`);
    try {
      const inv = await createInvoice({
        data: { accessToken: await getAccessToken(), clientId, ...draft },
      });
      toast.success(`Invoice ${inv.invoiceNumber} issued — now send it`);
      setPreview(null);
      if (draft.kind === "setup") resetSetup(priceList);
      if (draft.kind === "calling") resetCalling();
      await load();
      setSendFor(inv);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not issue the invoice");
    } finally {
      setBusy(null);
    }
  };

  const actions = (draft: Draft | null, disabledReason: string | null) => (
    <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
      {disabledReason && (
        <span className="mr-auto text-[11px] text-amber-600">{disabledReason}</span>
      )}
      <Button
        size="sm"
        variant="outline"
        className="h-8 gap-1.5 text-xs"
        disabled={!draft || !!disabledReason || busy !== null}
        onClick={() => draft && openPreview(draft)}
      >
        {busy === `preview:${draft?.kind}` ? (
          <Loader2 className="h-3 w-3 animate-spin" />
        ) : (
          <Eye className="h-3.5 w-3.5" />
        )}
        Preview
      </Button>
      <Button
        size="sm"
        variant="outline"
        className="h-8 gap-1.5 text-xs"
        disabled={!draft || !!disabledReason || busy !== null}
        onClick={() => draft && downloadProforma(draft)}
        title="Download a pro forma invoice (PDF) to share before issuing — nothing is saved"
      >
        {busy === `proforma:${draft?.kind}` ? (
          <Loader2 className="h-3 w-3 animate-spin" />
        ) : (
          <FileDown className="h-3.5 w-3.5" />
        )}
        Pro forma
      </Button>
      <Button
        size="sm"
        className="h-8 text-xs"
        disabled={!draft || !!disabledReason || busy !== null}
        onClick={() => {
          if (
            draft &&
            window.confirm("Issue this invoice? Invoice numbers can't be reused once given.")
          ) {
            void issue(draft);
          }
        }}
      >
        {busy === `issue:${draft?.kind}` ? (
          <Loader2 className="h-3 w-3 animate-spin" />
        ) : (
          "Issue invoice"
        )}
      </Button>
    </div>
  );

  const blocked = !supplierReady
    ? "Fill in SamvadX's own details first (Invoices → SamvadX details)"
    : !recipientReady
      ? "This company's legal name, address and state are needed first"
      : null;

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading…
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {showPriceList && (
        <CompanyPriceListCard
          clientId={clientId}
          priceList={priceList}
          defaultTermsDays={supplier?.paymentTermsDays ?? null}
          onSaved={load}
        />
      )}

      {/* ── Bill to ─────────────────────────────────────────────────────────────── */}
      <Card className={detailsComplete ? undefined : "border-amber-500/50"}>
        <CardHeader className="border-b border-border pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2 text-sm font-semibold">
              <FileText className="h-4 w-4 text-primary" />
              Bill to — {details.legalName || companyName}
              {detailsComplete ? (
                <span className="flex items-center gap-1 text-[11px] font-normal text-emerald-600">
                  <CheckCircle2 className="h-3.5 w-3.5" /> Details complete
                </span>
              ) : (
                <span className="flex items-center gap-1 text-[11px] font-normal text-amber-600">
                  <AlertTriangle className="h-3.5 w-3.5" /> Company hasn't finished its details
                </span>
              )}
            </CardTitle>
            {!editing && (
              <Button
                size="sm"
                variant="outline"
                className="h-7 gap-1 text-xs"
                onClick={() => {
                  setDraftDetails(details);
                  setTriedSave(false);
                  setEditing(true);
                }}
              >
                <Pencil className="h-3 w-3" /> Edit
              </Button>
            )}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Filled in by the company's admin on their Settings page — fetched here automatically.
            {!detailsComplete &&
              check.missing.length > 0 &&
              ` Still missing: ${check.missing.join(", ")}.`}
          </p>
        </CardHeader>
        <CardContent className="pt-4">
          {editing ? (
            <div className="space-y-3">
              <CompanyDetailsForm
                details={draftDetails}
                onChange={setDraftDetails}
                showMissing={triedSave}
              />
              <div className="flex justify-end gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-8 text-xs"
                  onClick={() => setEditing(false)}
                >
                  Cancel
                </Button>
                <Button
                  size="sm"
                  className="h-8 gap-1 text-xs"
                  disabled={savingDetails}
                  onClick={saveDetails}
                >
                  {savingDetails ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Save className="h-3 w-3" />
                  )}
                  Save details
                </Button>
              </div>
            </div>
          ) : (
            <dl className="grid gap-x-6 gap-y-2 text-xs sm:grid-cols-2 lg:grid-cols-3">
              <Detail label="Legal name" value={details.legalName} />
              <Detail
                label="GSTIN"
                value={details.gstUnregistered ? "Not registered for GST" : details.gstin}
                mono
              />
              <Detail label="PAN" value={details.pan} mono />
              <Detail label="CIN / LLPIN" value={details.cin || "—"} mono optional />
              <Detail label="Address" value={details.address ? fullAddress(details) : ""} wide />
              <Detail label="State (place of supply)" value={stateName(details.stateCode) ?? ""} />
              <Detail label="Billing email" value={details.email} />
              <Detail label="Billing phone" value={details.phone} />
              <Detail
                label="Authorised signatory"
                value={
                  details.signatoryName
                    ? `${details.signatoryName}${details.signatoryDesignation ? `, ${details.signatoryDesignation}` : ""}`
                    : ""
                }
              />
            </dl>
          )}
          {gstHint && !editing && (
            <p className="mt-3 text-[11px] text-muted-foreground">{gstHint}</p>
          )}
        </CardContent>
      </Card>

      {/* ── New invoice ─────────────────────────────────────────────────────────── */}
      <Card>
        <CardHeader className="border-b border-border pb-3">
          <CardTitle className="text-sm font-semibold">New invoice</CardTitle>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Pick what it's for.{" "}
            {supplier && !supplier.gstin
              ? "No GST is added while SamvadX has no GSTIN."
              : "Amounts are before GST; 18% GST is added."}{" "}
            Preview it first — it shows exactly what the company will receive.
          </p>
        </CardHeader>
        <CardContent className="pt-4">
          <Tabs defaultValue="setup">
            <TabsList className="mb-4 flex h-auto w-full flex-wrap justify-start gap-1">
              <TabsTrigger value="setup" className="text-xs">
                <Settings2 className="mr-1.5 h-3.5 w-3.5" />
                Setup
              </TabsTrigger>
              <TabsTrigger value="insights" className="text-xs">
                <Search className="mr-1.5 h-3.5 w-3.5" />
                Insights
                {topups.length > 0 && (
                  <Badge className="ml-1.5 h-4 px-1.5 text-[10px]">{topups.length}</Badge>
                )}
              </TabsTrigger>
              <TabsTrigger value="monthly" className="text-xs">
                <CalendarDays className="mr-1.5 h-3.5 w-3.5" />
                Monthly
              </TabsTrigger>
              <TabsTrigger value="calls" className="text-xs">
                <Phone className="mr-1.5 h-3.5 w-3.5" />
                Calls
                <span className="ml-1.5 rounded border border-border px-1 text-[9px] uppercase text-muted-foreground">
                  Soon
                </span>
              </TabsTrigger>
            </TabsList>

            {/* Setup — one total, plus what it includes (no price per item). */}
            <TabsContent value="setup" className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] text-muted-foreground">
                  {priceList.setupLines.length
                    ? "Filled in from this company's price list — change anything for this invoice only."
                    : "No setup fee saved for this company yet — type it in, or set it once in its price list."}
                </p>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 gap-1 text-[11px]"
                  onClick={() => resetSetup(priceList)}
                >
                  <RotateCcw className="h-3 w-3" /> Reset
                </Button>
              </div>
              <label className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-medium text-foreground">Setup fee (before GST) ₹</span>
                <Input
                  type="number"
                  min={0}
                  step="0.01"
                  value={setupAmount}
                  placeholder="0.00"
                  onChange={(e) => setSetupAmount(e.target.value)}
                  className="h-8 w-40 text-right text-xs"
                />
              </label>
              <label className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-medium text-foreground">Setup fee charged on</span>
                <Input
                  type="date"
                  max={today}
                  value={setupChargedOn}
                  onChange={(e) => setSetupChargedOn(e.target.value)}
                  className="h-8 w-40 text-xs"
                />
              </label>
              <p className="text-xs">
                <span className="font-medium text-foreground">Invoice date</span>{" "}
                <span className="tabular-nums">{formatIsoDate(today)}</span>
                <span className="ml-2 text-[11px] text-muted-foreground">
                  the day you issue it — both dates print on the invoice
                </span>
              </p>
              <div className="space-y-1">
                <p className="text-[11px] text-muted-foreground">
                  What it includes — printed as a list under the fee, without separate prices:
                </p>
                <IncludedItemsEditor items={setupItems} onChange={setSetupItems} />
              </div>
              {actions(
                setupCharged.length && setupChargedOn
                  ? { kind: "setup", lines: setupCharged, chargedOn: setupChargedOn }
                  : null,
                blocked ??
                  (!setupCharged.length
                    ? "Enter the setup fee"
                    : !setupChargedOn
                      ? "Enter the date the setup fee was charged"
                      : setupChargedOn > today
                        ? "The charge date can't be in the future"
                        : null),
              )}
            </TabsContent>

            {/* Insights */}
            <TabsContent value="insights" className="space-y-3">
              <p className="text-[11px] text-muted-foreground">
                One top-up can have two invoices: the recharge the company paid for, and the extra
                credit SamvadX gave on top. You decide the split — issue one, then the other for
                what is left. Top-ups fully invoiced aren't listed. Each prints two dates: the
                invoice date (the day you issue it, {formatIsoDate(today)}) and the recharge date
                below.
              </p>
              {!topups.length ? (
                <p className="rounded-md border border-dashed border-border px-3 py-6 text-center text-xs text-muted-foreground">
                  Every Insights top-up to this company has an invoice.
                </p>
              ) : (
                <ul className="divide-y divide-border rounded-md border border-border text-xs">
                  {topups.map((t) => {
                    const chargedOn = topupChargedOn[t.ledgerId] ?? istDayKey(t.createdAt);
                    const part: TopupPart =
                      topupPart[t.ledgerId] && t.availableParts.includes(topupPart[t.ledgerId])
                        ? topupPart[t.ledgerId]
                        : t.availableParts[0];
                    const leftToInvoice = Math.round((t.amount - t.invoicedSoFar) * 100) / 100;
                    const amountText = topupAmount[t.ledgerId] ?? String(t.suggestedAmount);
                    const amount = Math.round(Number(amountText) * 100) / 100;
                    // Prefilled with what the recharge holds beyond the paid amount; editable.
                    const extraSuggested = Math.max(
                      0,
                      Math.round((t.amount - t.takenBack - (amount || 0)) * 100) / 100,
                    );
                    const extraText =
                      topupExtra[t.ledgerId] ?? (extraSuggested > 0 ? String(extraSuggested) : "");
                    const extraCredit =
                      part === "recharge" ? Math.round((Number(extraText) || 0) * 100) / 100 : 0;
                    const dateProblem = !chargedOn
                      ? "Enter the recharge date"
                      : chargedOn > today
                        ? "The recharge date can't be in the future"
                        : !(amount > 0)
                          ? t.suggestedAmount <= 0 && topupAmount[t.ledgerId] === undefined
                            ? "All of it was taken back — nothing to invoice"
                            : "Enter an amount above ₹0"
                          : amount > leftToInvoice + 0.005
                            ? t.invoicedSoFar > 0
                              ? `Only ${formatRupees(leftToInvoice)} is left to invoice`
                              : `Can't be more than the ${formatRupees(t.amount)} recharged`
                            : extraCredit < 0 || amount + extraCredit > t.amount + 0.005
                              ? `Invoice + extra credit can't be more than the ${formatRupees(t.amount)} recharged`
                              : null;
                    const draft: Draft = {
                      kind: "insights_topup",
                      walletLedgerId: t.ledgerId,
                      chargedOn,
                      amount,
                      part,
                      ...(extraCredit > 0 ? { extraCredit } : {}),
                    };
                    return (
                      <li
                        key={t.ledgerId}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                      >
                        <span>
                          <span className="font-medium tabular-nums">{formatRupees(t.amount)}</span>
                          <span className="ml-2 text-muted-foreground">
                            top-up of{" "}
                            {new Date(t.createdAt).toLocaleDateString("en-IN", {
                              timeZone: "Asia/Kolkata",
                              day: "2-digit",
                              month: "short",
                              year: "numeric",
                            })}
                            {t.note ? ` · ${t.note}` : ""}
                          </span>
                          {t.invoicedSoFar > 0 && (
                            <span className="block text-[11px] text-muted-foreground">
                              {formatRupees(t.invoicedSoFar)} already invoiced
                              {` · ${formatRupees(leftToInvoice)} left`}
                            </span>
                          )}
                          {t.takenBack > 0 && (
                            <span className="block text-[11px] text-amber-600">
                              {formatRupees(t.takenBack)} of it was taken back — invoice defaults to{" "}
                              {formatRupees(t.suggestedAmount)}
                            </span>
                          )}
                        </span>
                        <span className="flex flex-wrap items-center gap-1.5">
                          <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                            Invoice for
                            <Select
                              value={part}
                              onValueChange={(v) =>
                                setTopupPart((m) => ({ ...m, [t.ledgerId]: v as TopupPart }))
                              }
                            >
                              <SelectTrigger className="h-7 w-56 text-xs">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {t.availableParts.map((p) => (
                                  <SelectItem key={p} value={p} className="text-xs">
                                    {TOPUP_PART_LABEL[p]}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </label>
                          <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                            {part === "extra_credit" ? "Credited on" : "Recharged on"}
                            <Input
                              type="date"
                              max={today}
                              value={chargedOn}
                              onChange={(e) =>
                                setTopupChargedOn((m) => ({ ...m, [t.ledgerId]: e.target.value }))
                              }
                              className="h-7 w-36 text-xs"
                            />
                          </label>
                          <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                            Invoice ₹
                            <Input
                              type="number"
                              min={0}
                              max={leftToInvoice}
                              step="0.01"
                              value={amountText}
                              onChange={(e) =>
                                setTopupAmount((m) => ({ ...m, [t.ledgerId]: e.target.value }))
                              }
                              className="h-7 w-28 text-right text-xs"
                            />
                          </label>
                          {part === "recharge" && (
                            <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                              Extra credit given (free) ₹
                              <Input
                                type="number"
                                min={0}
                                step="0.01"
                                placeholder="0"
                                value={extraText}
                                onChange={(e) =>
                                  setTopupExtra((m) => ({ ...m, [t.ledgerId]: e.target.value }))
                                }
                                className="h-7 w-24 text-right text-xs"
                              />
                            </label>
                          )}
                          {dateProblem && (
                            <span className="text-[11px] text-amber-600">{dateProblem}</span>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 gap-1 text-xs"
                            disabled={!!blocked || !!dateProblem || busy !== null}
                            onClick={() => openPreview(draft)}
                          >
                            <Eye className="h-3 w-3" /> Preview
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 gap-1 text-xs"
                            disabled={!!blocked || !!dateProblem || busy !== null}
                            onClick={() => downloadProforma(draft)}
                            title="Download a pro forma invoice (PDF) — nothing is saved"
                          >
                            <FileDown className="h-3 w-3" /> Pro forma
                          </Button>
                          <Button
                            size="sm"
                            className="h-7 text-xs"
                            disabled={!!blocked || !!dateProblem || busy !== null}
                            onClick={() => {
                              if (
                                window.confirm(
                                  `Issue the Insights invoice for ${formatRupees(amount)} + GST?` +
                                    (extraCredit > 0
                                      ? ` It will also show ${formatRupees(extraCredit)} extra credit given free.`
                                      : ""),
                                )
                              ) {
                                void issue(draft);
                              }
                            }}
                          >
                            Issue invoice
                          </Button>
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
              {blocked && <p className="text-[11px] text-amber-600">{blocked}</p>}
            </TabsContent>

            {/* Monthly */}
            <TabsContent value="monthly" className="space-y-3">
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <label className="flex items-center gap-2">
                  <span className="text-muted-foreground">Month</span>
                  <Select value={month} onValueChange={setMonth}>
                    <SelectTrigger className="h-8 w-44 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {months.map((m) => (
                        <SelectItem key={m} value={m} className="text-xs">
                          {monthLabel(m)}
                          {billedMonths.has(m) ? " · invoiced" : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </label>
                {priceList.perSeatFee > 0 && (
                  <label className="flex items-center gap-2">
                    <span className="text-muted-foreground">Agent seats</span>
                    <Input
                      type="number"
                      min={0}
                      value={seats}
                      onChange={(e) => setSeats(e.target.value)}
                      className="h-8 w-20 text-right text-xs"
                    />
                    <span className="text-[11px] text-muted-foreground">
                      ({activeAgents} active now)
                    </span>
                  </label>
                )}
              </div>
              {monthlyLines.length === 0 ? (
                <p className="rounded-md border border-dashed border-border px-3 py-6 text-center text-xs text-muted-foreground">
                  No monthly fee or per-seat price in this company's price list yet.
                </p>
              ) : (
                <ul className="divide-y divide-border rounded-md border border-border text-xs">
                  {monthlyLines.map((l, n) => (
                    <li key={n} className="flex items-center justify-between gap-3 px-3 py-1.5">
                      <span>{l.description}</span>
                      <span className="tabular-nums">
                        {l.quantity && l.rate ? `${l.quantity} × ${formatRupees(l.rate)} = ` : ""}
                        {formatRupees(l.amount)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {actions(
                monthlyLines.length
                  ? { kind: "monthly", periodMonth: month, lines: monthlyLines }
                  : null,
                blocked ??
                  (billedMonths.has(month)
                    ? `${monthLabel(month)} is already invoiced — cancel that invoice first to reissue`
                    : monthlyLines.length
                      ? null
                      : "Set a monthly fee or per-seat price in the price list first"),
              )}
            </TabsContent>

            {/* Calls */}
            <TabsContent value="calls" className="space-y-3">
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <label className="flex items-center gap-2">
                  <span className="text-muted-foreground">Month</span>
                  <Select value={callingMonth} onValueChange={pickCallingMonth}>
                    <SelectTrigger className="h-8 w-44 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {months.map((m) => (
                        <SelectItem key={m} value={m} className="text-xs">
                          {monthLabel(m)}
                          {billedCallingMonths.has(m) ? " · invoiced" : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </label>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 gap-1 text-[11px]"
                  onClick={resetCalling}
                >
                  <RotateCcw className="h-3 w-3" /> Reset to today's counts & price list
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <span className="text-muted-foreground">Billing period</span>
                <label className="flex items-center gap-1.5">
                  <span className="text-muted-foreground">From</span>
                  <Input
                    type="date"
                    value={callingFrom}
                    onChange={(e) => setCallingFrom(e.target.value)}
                    className="h-8 w-36 text-xs"
                  />
                </label>
                <label className="flex items-center gap-1.5">
                  <span className="text-muted-foreground">To</span>
                  <Input
                    type="date"
                    value={callingTo}
                    onChange={(e) => setCallingTo(e.target.value)}
                    className="h-8 w-36 text-xs"
                  />
                </label>
                <span className="text-[11px] text-muted-foreground">
                  Printed on the invoice. Starts as the whole month; change it for a part month.
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs">
                <span className="font-medium">Managers</span>
                <Tabs
                  value={managersCall ? "calling" : "reports"}
                  onValueChange={(v) => pickManagersCall(v === "calling")}
                >
                  <TabsList className="h-7">
                    <TabsTrigger value="reports" className="h-6 px-2 text-[11px]">
                      Reports only
                    </TabsTrigger>
                    <TabsTrigger value="calling" className="h-6 px-2 text-[11px]">
                      Calling + reports
                    </TabsTrigger>
                  </TabsList>
                </Tabs>
                <span className="text-[11px] text-muted-foreground">
                  "Managers can call" is {companyManagersCall ? "ON" : "OFF"} for this company
                  (Calling tab), so this starts on{" "}
                  {companyManagersCall ? "calling + reports" : "reports only"}.
                  {managersCall !== companyManagersCall && (
                    <span className="text-amber-600"> Changed for this invoice only.</span>
                  )}
                </span>
              </div>
              <div className="overflow-x-auto rounded-md border border-border">
                <table className="w-full text-xs">
                  <thead className="bg-muted/40 text-[11px] text-muted-foreground">
                    <tr>
                      <th className="px-3 py-1.5 text-left font-medium">Item</th>
                      <th className="px-3 py-1.5 text-right font-medium">Quantity</th>
                      <th className="px-3 py-1.5 text-right font-medium">Price per month (₹)</th>
                      <th className="px-3 py-1.5 text-right font-medium">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {items.map((item) => {
                      const row = callingForm[item.key];
                      const qty = Math.max(0, Number(row.qty) || 0);
                      const rate = Math.max(0, Number(row.rate) || 0);
                      const set = (patch: Partial<{ qty: string; rate: string }>) =>
                        setCallingForm((f) => ({ ...f, [item.key]: { ...f[item.key], ...patch } }));
                      const agentsQty = Math.max(0, Math.floor(Number(agentsQtyStr) || 0));
                      const managersQty = Math.max(0, Math.floor(Number(managersQtyStr) || 0));
                      const mgrIncluded = managersCall ? managersQty * perManagerNum : 0;
                      return (
                        <tr key={item.key}>
                          <td className="px-3 py-1.5">
                            <div>{item.label}</div>
                            {item.key === "numbers" ? (
                              <div className="text-[11px] text-muted-foreground">
                                Held now: {callingCounts.numbers} · included with agent seats:{" "}
                                {agentsQty * perAgentNum} ({agentsQty} × {perAgentNum})
                                {managersCall && (
                                  <>
                                    {" "}
                                    · with manager seats: {mgrIncluded} ({managersQty} ×{" "}
                                    {perManagerNum})
                                  </>
                                )}
                              </div>
                            ) : (
                              <div className="text-[11px] text-muted-foreground">
                                Now: {callingCounts[item.key]} {item.unit}
                                {item.key !== "storageGb" && callingCounts[item.key] !== 1
                                  ? "s"
                                  : ""}
                              </div>
                            )}
                            {item.key === "agents" && (
                              <label className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                                DIDs included per agent
                                <Input
                                  type="number"
                                  min={0}
                                  max={MAX_DIDS_PER_AGENT}
                                  step="1"
                                  value={didsPerAgent}
                                  onChange={(e) => setDidsPerAgent(e.target.value)}
                                  className="h-6 w-14 text-right text-[11px]"
                                />
                                {perAgentNum > 0 && <span>= {agentsQty * perAgentNum} DIDs</span>}
                              </label>
                            )}
                            {item.key === "managers" && managersCall && (
                              <label className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                                DIDs included per manager
                                <Input
                                  type="number"
                                  min={0}
                                  max={MAX_DIDS_PER_AGENT}
                                  step="1"
                                  value={didsPerManager}
                                  onChange={(e) => setDidsPerManager(e.target.value)}
                                  className="h-6 w-14 text-right text-[11px]"
                                />
                                {perManagerNum > 0 && <span>= {mgrIncluded} DIDs</span>}
                              </label>
                            )}
                          </td>
                          <td className="px-3 py-1.5 text-right">
                            <Input
                              type="number"
                              min={0}
                              step={item.key === "storageGb" ? "0.01" : "1"}
                              value={row.qty}
                              onChange={(e) => set({ qty: e.target.value })}
                              className="ml-auto h-7 w-24 text-right text-xs"
                            />
                          </td>
                          <td className="px-3 py-1.5 text-right">
                            <Input
                              type="number"
                              min={0}
                              step="0.01"
                              value={row.rate}
                              placeholder="0 = not charged"
                              onChange={(e) => set({ rate: e.target.value })}
                              className="ml-auto h-7 w-28 text-right text-xs"
                            />
                          </td>
                          <td className="px-3 py-1.5 text-right tabular-nums">
                            {qty > 0 && rate > 0 ? formatRupees(qty * rate) : "—"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-border font-medium">
                      <td className="px-3 py-1.5" colSpan={3}>
                        Total before GST
                      </td>
                      <td className="px-3 py-1.5 text-right tabular-nums">
                        {formatRupees(callingLines.reduce((n, l) => n + l.amount, 0))}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              <p className="text-[11px] text-muted-foreground">
                Quantities start from what the company holds today: active agents, active admins and
                managers, call recordings SamvadX keeps for them, numbers held beyond the DIDs
                included with the agent seats (extra DIDs), and numbers in its daily fresh set.
                Prices come from the price list. Change either here for this invoice only; a line
                with no quantity or no price is left off.
              </p>
              {actions(
                callingLines.length
                  ? {
                      kind: "calling",
                      periodMonth: callingMonth,
                      periodFrom: callingFrom,
                      periodTo: callingTo,
                      lines: callingLines,
                    }
                  : null,
                blocked ??
                  callingPeriodProblem ??
                  didsPerAgentProblem ??
                  (billedCallingMonths.has(callingMonth)
                    ? `${monthLabel(callingMonth)} already has a calling invoice — cancel it first to reissue`
                    : callingLines.length
                      ? null
                      : "Enter a quantity and a price for at least one line"),
              )}
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>

      {/* ── Issued ──────────────────────────────────────────────────────────────── */}
      <Card>
        <CardHeader className="border-b border-border pb-3">
          <CardTitle className="text-sm font-semibold">Issued invoices</CardTitle>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Send each one to the company; "Viewed" shows once one of their admins opens it. Open an
            invoice to record payments or issue a credit note.
          </p>
        </CardHeader>
        <CardContent className="pt-4">
          <InvoiceTable invoices={invoices} onChanged={load} onSend={setSendFor} />
        </CardContent>
      </Card>

      {proforma && (
        <PrintNow fileTitle={proformaFileTitle(proforma)} onDone={() => setProforma(null)}>
          <InvoiceDocument invoice={proforma} proforma />
        </PrintNow>
      )}
      <InvoicePreviewDialog
        invoice={preview?.invoice ?? null}
        issuing={busy?.startsWith("issue:") ?? false}
        onClose={() => setPreview(null)}
        onIssue={() => preview && void issue(preview.draft)}
      />
      <SendInvoiceDialog
        key={sendFor?.id ?? "none"}
        invoice={sendFor}
        suggestions={[details.email, ...adminEmails].filter(Boolean)}
        onClose={() => setSendFor(null)}
        onSent={load}
      />
    </div>
  );
}

function Detail({
  label,
  value,
  mono,
  wide,
  optional,
}: {
  label: string;
  value: string;
  mono?: boolean;
  wide?: boolean;
  optional?: boolean;
}) {
  return (
    <div className={wide ? "sm:col-span-2" : undefined}>
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd
        className={`${mono ? "font-mono" : ""} ${value ? "text-foreground" : optional ? "text-muted-foreground" : "text-amber-600"}`}
      >
        {value || "Not filled in"}
      </dd>
    </div>
  );
}
