// Settlement amounts for the AI, set by the portfolio's own manager or an admin (user, 2026-12-24).
// Table ai_settlement_offers, server-only. Rules: settlement-offers.ts.
import { createServerFn } from "@tanstack/react-start";
import { idSchema, tokenSchema, z } from "./schemas";
import { getSupabaseAdmin, verifyCaller, type VerifiedCaller } from "./supabase-admin.server";
import { requirePortfolioOwner, type OwnedPortfolio } from "./portfolio-owner.server";
import { fetchAllRows } from "./fetch-all-rows";
import { aiSettings } from "./ai-agent/settings.server";
import { accountInput, type QueueAccount } from "./ai-agent/queue-rules";
import { OFFER_ROWS_MAX, offerForAi, offerProblem, planOffers } from "./settlement-offers";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- table newer than generated types
const db = () => getSupabaseAdmin() as any;
const WHAT = "settlement amounts";
const COLS =
  "id, name, portfolio_id, loan_reference, loan_amount, outstanding_balance, principal_amount, dpd, extra";

type Account = QueueAccount & { id: string; portfolio_id: string };
interface Saved {
  debtor_id: string;
  amount: number | string | null;
  set_at: string;
  agents?: { name: string } | null;
}

async function signedIn(token: string): Promise<VerifiedCaller> {
  const caller = await verifyCaller(token);
  if (!caller?.clientId) throw new Error("Please sign in again.");
  return caller;
}

/** Amount due and the bank file's own offer, read exactly as an AI call reads them. */
function fileAmounts(a: Account) {
  const { amountDue, settlementOffer } = accountInput(a, "", "");
  return { due: amountDue, file: settlementOffer };
}

function requireOpen(p: OwnedPortfolio) {
  if (p.closed_at || p.deleted_at) throw new Error("This portfolio is closed.");
}

async function ownAccount(caller: VerifiedCaller, debtorId: string): Promise<Account> {
  const { data } = await db()
    .from("debtors")
    .select(COLS)
    .eq("id", debtorId)
    .eq("client_id", caller.clientId)
    .maybeSingle();
  if (!data) throw new Error("Borrower not found.");
  return data as Account;
}

export interface SettlementOffer {
  /** What the AI may accept now; null = none. */
  amount: number | null;
  /** Where it comes from. */
  from: "samvadx" | "file" | null;
  due: number | null;
  setBy: string | null;
  setAt: string | null;
  /** The company's own switch, "The AI may name a settlement amount". */
  switchOn: boolean;
}

async function offerOf(caller: VerifiedCaller, a: Account): Promise<SettlementOffer> {
  const [{ data, error }, settings] = await Promise.all([
    db()
      .from("ai_settlement_offers")
      .select("debtor_id, amount, set_at, agents(name)")
      .eq("debtor_id", a.id)
      .maybeSingle(),
    aiSettings(caller.clientId!),
  ]);
  if (error) throw new Error("Could not load the settlement amount.");
  const saved = data as Saved | null;
  const { due, file } = fileAmounts(a);
  const amount = offerForAi(saved, file, due);
  return {
    amount,
    from: amount === null ? null : saved ? "samvadx" : "file",
    due,
    setBy: saved?.agents?.name ?? null,
    setAt: saved?.set_at ?? null,
    switchOn: !!settings?.offerSettlement,
  };
}

/** Null = not theirs to change: the box doesn't show. */
export const getSettlementOffer = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, debtorId: idSchema }).parse(d),
  )
  .handler(async ({ data }): Promise<SettlementOffer | null> => {
    const caller = await signedIn(data.accessToken);
    if (caller.role !== "admin" && caller.role !== "manager") return null;
    const a = await ownAccount(caller, data.debtorId);
    const mine = await requirePortfolioOwner(caller, a.portfolio_id, WHAT).catch(() => null);
    if (!mine || mine.closed_at || mine.deleted_at) return null;
    return offerOf(caller, a);
  });

export const setSettlementOffer = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        debtorId: idSchema,
        /** Null = no offer, whatever the bank file says. */
        amount: z.number().int().positive().max(100_000_000).nullable(),
      })
      .parse(d),
  )
  .handler(async ({ data }): Promise<SettlementOffer> => {
    const caller = await signedIn(data.accessToken);
    const a = await ownAccount(caller, data.debtorId);
    requireOpen(await requirePortfolioOwner(caller, a.portfolio_id, WHAT));
    const problem = data.amount === null ? null : offerProblem(data.amount, fileAmounts(a).due);
    if (problem) throw new Error(problem);
    await save(caller, a.portfolio_id, [{ debtorId: a.id, amount: data.amount }]);
    return offerOf(caller, a);
  });

async function save(
  caller: VerifiedCaller,
  portfolioId: string,
  rows: { debtorId: string; amount: number | null }[],
): Promise<void> {
  const at = new Date().toISOString();
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await db()
      .from("ai_settlement_offers")
      .upsert(
        rows.slice(i, i + 500).map((r) => ({
          debtor_id: r.debtorId,
          client_id: caller.clientId,
          portfolio_id: portfolioId,
          amount: r.amount,
          set_by: caller.agentId,
          set_at: at,
        })),
        { onConflict: "debtor_id" },
      );
    if (error)
      throw new Error(
        i ? `Only the first ${i} were saved. Please upload the file again.` : "Could not save.",
      );
  }
}

/** Accounts still to be collected: a paid or removed one needs no settlement. */
async function accountsOf(portfolioId: string): Promise<Account[]> {
  const { data, error } = await fetchAllRows<Account>((from, to) =>
    db()
      .from("debtors")
      .select(COLS)
      .eq("portfolio_id", portfolioId)
      .is("archived_at", null)
      .not("status", "in", "(paid,removed)")
      .order("id")
      .range(from, to),
  );
  if (error) throw new Error("Could not read the portfolio's accounts.");
  return data ?? [];
}

export interface OfferSheetRow {
  loan: string;
  name: string;
  due: number | null;
  amount: number | null;
}

/** The list to fill in: every open account with what the AI has now. */
export const getOfferSheet = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, portfolioId: idSchema }).parse(d),
  )
  .handler(async ({ data }): Promise<OfferSheetRow[]> => {
    const caller = await signedIn(data.accessToken);
    await requirePortfolioOwner(caller, data.portfolioId, WHAT);
    const [accounts, saved] = await Promise.all([
      accountsOf(data.portfolioId),
      fetchAllRows<Saved>((from, to) =>
        db()
          .from("ai_settlement_offers")
          .select("debtor_id, amount, set_at")
          .eq("portfolio_id", data.portfolioId)
          .order("debtor_id")
          .range(from, to),
      ),
    ]);
    if (saved.error) throw new Error("Could not load the settlement amounts.");
    const byId = new Map((saved.data ?? []).map((s) => [s.debtor_id, s]));
    return accounts
      .filter((a) => a.loan_reference)
      .map((a) => {
        const { due, file } = fileAmounts(a);
        return {
          loan: a.loan_reference!,
          name: a.name,
          due,
          amount: offerForAi(byId.get(a.id) ?? null, file, due),
        };
      });
  });

export interface OfferUploadResult {
  saved: number;
  notFound: string[];
  tooHigh: string[];
  conflicting: string[];
}

/** `check` only says what would happen. */
export const uploadSettlementOffers = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        portfolioId: idSchema,
        check: z.boolean(),
        rows: z
          .array(
            z.object({
              loan: z.string().min(1).max(200),
              amount: z.number().int().positive().max(100_000_000),
            }),
          )
          .min(1)
          .max(OFFER_ROWS_MAX),
      })
      .parse(d),
  )
  .handler(async ({ data }): Promise<OfferUploadResult> => {
    const caller = await signedIn(data.accessToken);
    requireOpen(await requirePortfolioOwner(caller, data.portfolioId, WHAT));
    const accounts = await accountsOf(data.portfolioId);
    const plan = planOffers(
      data.rows,
      accounts.map((a) => ({ id: a.id, loan: a.loan_reference, due: fileAmounts(a).due })),
    );
    if (!data.check) await save(caller, data.portfolioId, plan.save);
    return {
      saved: plan.save.length,
      notFound: plan.notFound,
      tooHigh: plan.tooHigh,
      conflicting: plan.conflicting,
    };
  });
