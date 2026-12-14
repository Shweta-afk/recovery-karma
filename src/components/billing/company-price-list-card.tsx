// Superadmin → company → Billing: the company's price list — set once, then every invoice opens
// prefilled from it and its contract schedule is generated from it. Saving a change to an
// existing price list drafts a contract change for review (Superadmin → Contracts).

import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Loader2, Plus, Save, Tags, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  CALLING_PRICE_FIELDS,
  MAX_DIDS_PER_AGENT,
  SETUP_LINE_ITEMS,
  setupLine,
  setupPackage,
  sumLines,
  type CallingPrices,
  type PriceList,
} from "@/lib/invoice-math";
import { IncludedItemsEditor } from "./included-items-editor";
import { getAccessToken } from "@/lib/access-token";
import { savePriceList } from "@/lib/billing-actions.server";
import { formatRupees } from "./invoice-document";

type DraftLine = { description: string; amount: string };

const toDraft = (lines: { description: string; amount: number }[]): DraftLine[] =>
  lines.map((l) => ({ description: l.description, amount: String(l.amount) }));
const fromDraft = (lines: DraftLine[]) =>
  lines
    .map((l) => ({ description: l.description.trim(), amount: Number(l.amount) || 0 }))
    .filter((l) => l.description);

function LinesEditor({
  lines,
  onChange,
  addLabel,
}: {
  lines: DraftLine[];
  onChange: (l: DraftLine[]) => void;
  addLabel: string;
}) {
  const set = (i: number, patch: Partial<DraftLine>) =>
    onChange(lines.map((l, n) => (n === i ? { ...l, ...patch } : l)));
  return (
    <div className="space-y-1.5">
      {lines.map((l, i) => (
        <div key={i} className="flex items-center gap-2">
          <Input
            value={l.description}
            onChange={(e) => set(i, { description: e.target.value })}
            placeholder="What it's for"
            className="h-8 flex-1 text-xs"
          />
          <span className="text-xs text-muted-foreground">₹</span>
          <Input
            type="number"
            min={0}
            step="0.01"
            value={l.amount}
            onChange={(e) => set(i, { amount: e.target.value })}
            placeholder="0"
            className="h-8 w-28 text-right text-xs"
          />
          <Button
            size="sm"
            variant="ghost"
            className="h-8 w-8 p-0 text-muted-foreground"
            aria-label="Remove line"
            onClick={() => onChange(lines.filter((_, n) => n !== i))}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      ))}
      <Button
        size="sm"
        variant="ghost"
        className="h-7 gap-1 text-[11px]"
        onClick={() => onChange([...lines, { description: "", amount: "" }])}
      >
        <Plus className="h-3 w-3" /> {addLabel}
      </Button>
    </div>
  );
}

export function CompanyPriceListCard({
  clientId,
  priceList,
  defaultTermsDays,
  onSaved,
}: {
  clientId: string;
  priceList: PriceList;
  /** SamvadX's default payment terms, shown as the placeholder. */
  defaultTermsDays: number | null;
  onSaved: () => Promise<void> | void;
}) {
  const empty =
    !priceList.setupLines.length &&
    !priceList.monthlyLines.length &&
    !priceList.perSeatFee &&
    !Object.values(priceList.calling).some((v) => v > 0) &&
    priceList.paymentTermsDays === null;
  // The setup fee is one total; the items only say what it covers (user, 2026-10-12).
  const [setupAmount, setSetupAmount] = useState("");
  const [setupItems, setSetupItems] = useState<string[]>([]);
  const [monthly, setMonthly] = useState<DraftLine[]>([]);
  const [perSeat, setPerSeat] = useState("");
  const [terms, setTerms] = useState("");
  const [calling, setCalling] = useState<Record<keyof CallingPrices, string>>(
    {} as Record<keyof CallingPrices, string>,
  );
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    // A company with no price list yet starts from the standard list of what setup includes.
    const pkg = setupPackage(priceList.setupLines);
    setSetupAmount(pkg.amount ? String(pkg.amount) : "");
    setSetupItems(pkg.includes.length ? pkg.includes : [...SETUP_LINE_ITEMS]);
    setMonthly(
      priceList.monthlyLines.length
        ? toDraft(priceList.monthlyLines)
        : [{ description: "Platform fee", amount: "" }],
    );
    setPerSeat(priceList.perSeatFee ? String(priceList.perSeatFee) : "");
    setTerms(priceList.paymentTermsDays === null ? "" : String(priceList.paymentTermsDays));
    setCalling({
      ...(Object.fromEntries(
        CALLING_PRICE_FIELDS.map((i) => [
          i.price,
          priceList.calling[i.price] ? String(priceList.calling[i.price]) : "",
        ]),
      ) as Record<keyof CallingPrices, string>),
      didsPerAgent: priceList.calling.didsPerAgent ? String(priceList.calling.didsPerAgent) : "",
      didsPerManager: priceList.calling.didsPerManager
        ? String(priceList.calling.didsPerManager)
        : "",
    });
  }, [priceList]);

  const save = async () => {
    const didsNum = calling.didsPerAgent?.trim() ? Number(calling.didsPerAgent) : 0;
    const mgrDidsNum = calling.didsPerManager?.trim() ? Number(calling.didsPerManager) : 0;
    const okDids = (n: number) => Number.isInteger(n) && n >= 0 && n <= MAX_DIDS_PER_AGENT;
    if (!okDids(didsNum) || !okDids(mgrDidsNum)) {
      toast.error(`DIDs per seat must be a whole number from 0 to ${MAX_DIDS_PER_AGENT}`);
      return;
    }
    const termsNum = terms.trim() === "" ? null : Number(terms);
    if (termsNum !== null && (!Number.isInteger(termsNum) || termsNum < 0 || termsNum > 365)) {
      toast.error("Payment terms must be a whole number of days (0–365), or blank");
      return;
    }
    setSaving(true);
    try {
      const accessToken = await getAccessToken();
      const res = await savePriceList({
        data: {
          accessToken,
          clientId,
          // One setup line: the total, with what it includes listed under it.
          setupLines:
            Number(setupAmount) > 0 || setupItems.some((i) => i.trim())
              ? [setupLine(Number(setupAmount) || 0, setupItems)]
              : [],
          monthlyLines: fromDraft(monthly),
          perSeatFee: Number(perSeat) || 0,
          paymentTermsDays: termsNum,
          calling: {
            ...(Object.fromEntries(
              CALLING_PRICE_FIELDS.map((i) => [
                i.price,
                Math.max(0, Number(calling[i.price]) || 0),
              ]),
            ) as unknown as CallingPrices),
            didsPerAgent: didsNum,
            didsPerManager: mgrDidsNum,
          },
        },
      });
      if (!res.changes.length) toast.success("Price list saved (no changes)");
      else if (res.draftId) {
        toast.success("Price list saved — a draft contract update was created under Contracts");
      } else toast.success("Price list saved");
      await onSaved();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save the price list");
    } finally {
      setSaving(false);
    }
  };

  const monthlyTotal = sumLines(fromDraft(monthly).filter((l) => l.amount > 0));

  return (
    <Card>
      <CardHeader className="border-b border-border pb-3">
        <CardTitle className="flex items-center gap-2 text-sm font-semibold">
          <Tags className="h-4 w-4 text-primary" />
          Price list
        </CardTitle>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Set this company's prices once (before GST). Setup, monthly and calling invoices open
          prefilled from here, and its contract schedule is generated from it. Insights prices are
          on the Settings tab. {empty ? "Nothing saved yet." : ""}
        </p>
      </CardHeader>
      <CardContent className="space-y-5 pt-4">
        <div className="space-y-2">
          <h3 className="text-xs font-semibold">One-time setup fee</h3>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-muted-foreground">Total (before GST) ₹</span>
            <Input
              type="number"
              min={0}
              step="0.01"
              value={setupAmount}
              onChange={(e) => setSetupAmount(e.target.value)}
              placeholder="0"
              className="h-8 w-36 text-right text-xs"
            />
          </div>
          <p className="text-[11px] text-muted-foreground">
            What it includes — listed on the invoice under the setup fee, without separate prices:
          </p>
          <IncludedItemsEditor items={setupItems} onChange={setSetupItems} />
        </div>

        <div className="space-y-2">
          <div className="flex items-baseline justify-between">
            <h3 className="text-xs font-semibold">Monthly fee</h3>
            <span className="text-[11px] text-muted-foreground">
              Fixed {formatRupees(monthlyTotal)} / month + seats
            </span>
          </div>
          <LinesEditor lines={monthly} onChange={setMonthly} addLabel="Add monthly line" />
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-muted-foreground">Price per agent seat per month ₹</span>
            <Input
              type="number"
              min={0}
              step="0.01"
              value={perSeat}
              onChange={(e) => setPerSeat(e.target.value)}
              placeholder="0 = no seat charge"
              className="h-8 w-36 text-right text-xs"
            />
          </div>
        </div>

        <div className="space-y-2">
          <h3 className="text-xs font-semibold">Calling (monthly calling invoice)</h3>
          <label className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-muted-foreground">
              DIDs included with each agent seat
              <span className="block text-[10px]">
                Usually 2 or 3. Numbers held beyond agents × this are billed as extra DIDs.
              </span>
            </span>
            <Input
              type="number"
              min={0}
              max={MAX_DIDS_PER_AGENT}
              step="1"
              value={calling.didsPerAgent ?? ""}
              onChange={(e) => setCalling((c) => ({ ...c, didsPerAgent: e.target.value }))}
              placeholder="0"
              className="h-8 w-20 text-right text-xs"
            />
          </label>
          <label className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-muted-foreground">
              DIDs included with each manager seat (when managers can call)
              <span className="block text-[10px]">
                Counted only for companies with "Managers can call" on. Reports-only managers get
                none.
              </span>
            </span>
            <Input
              type="number"
              min={0}
              max={MAX_DIDS_PER_AGENT}
              step="1"
              value={calling.didsPerManager ?? ""}
              onChange={(e) => setCalling((c) => ({ ...c, didsPerManager: e.target.value }))}
              placeholder="0"
              className="h-8 w-20 text-right text-xs"
            />
          </label>
          <div className="grid gap-2 sm:grid-cols-2">
            {CALLING_PRICE_FIELDS.map((i) => (
              <label key={i.price} className="flex items-center justify-between gap-2 text-xs">
                <span className="text-muted-foreground">
                  {i.label} — per {i.unit} per month ₹
                  {i.hint && <span className="block text-[10px]">{i.hint}</span>}
                </span>
                <Input
                  type="number"
                  min={0}
                  step="0.01"
                  value={calling[i.price] ?? ""}
                  onChange={(e) => setCalling((c) => ({ ...c, [i.price]: e.target.value }))}
                  placeholder="0 = not charged"
                  className="h-8 w-32 text-right text-xs"
                />
              </label>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-muted-foreground">Payment due (days after invoice)</span>
          <Input
            type="number"
            min={0}
            max={365}
            value={terms}
            onChange={(e) => setTerms(e.target.value)}
            placeholder={defaultTermsDays === null ? "Standard" : `Standard (${defaultTermsDays})`}
            className="h-8 w-36 text-xs"
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" className="gap-1 text-xs" disabled={saving} onClick={save}>
            {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
            Save price list
          </Button>
          <span className="text-[11px] text-muted-foreground">
            Changing saved prices creates a draft contract update on{" "}
            <Link to="/superadmin/contracts" className="text-primary hover:underline">
              Contracts
            </Link>{" "}
            for you to review — nothing is sent to the company until you publish it.
          </span>
        </div>
      </CardContent>
    </Card>
  );
}
