// The daily bank paid file is the CURRENT state (user, 2026-11-29): for every loan it lists,
// the bank-reported payments from earlier files are replaced by this file's — in every portfolio
// of the company (2026-11-30). Agents/managers
// have no DELETE on payments under RLS, so the clear step runs here with the service role,
// after checking the caller and that every debtor is in a portfolio of the caller's company.
import { createServerFn } from "@tanstack/react-start";
import { z, tokenSchema, idSchema } from "./schemas";
import { getSupabaseAdmin, verifyCaller } from "./supabase-admin.server";
import { requireService } from "./service-pause.server";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose client for brevity
const db = () => getSupabaseAdmin() as any;

export const clearBankReportedPayments = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        portfolioId: idSchema,
        debtorIds: z.array(idSchema).max(50_000),
      })
      .parse(d),
  )
  .handler(async ({ data }): Promise<{ removed: number; amount: number }> => {
    const c = await verifyCaller(data.accessToken);
    if (!c) throw new Error("Not authenticated");
    if (c.role !== "admin" && c.role !== "manager")
      throw new Error("Only managers and admins can upload paid files");
    await requireService(c.clientId, "uploads");
    const { data: pf } = await db()
      .from("portfolios")
      .select("id")
      .eq("id", data.portfolioId)
      .eq("client_id", c.clientId)
      .maybeSingle();
    if (!pf) throw new Error("Portfolio not found");
    // The loan IDs of THIS portfolio's debtors the browser named (it can only narrow), then
    // every bank payment on those loans in any portfolio of the company (user, 2026-11-30).
    const refs = new Set<string>();
    for (let i = 0; i < data.debtorIds.length; i += 200) {
      const { data: own } = await db()
        .from("debtors")
        .select("loan_reference")
        .eq("portfolio_id", data.portfolioId)
        .in("id", data.debtorIds.slice(i, i + 200));
      for (const r of (own ?? []) as { loan_reference: string | null }[]) {
        const ref = r.loan_reference?.trim().toLowerCase();
        if (ref) refs.add(ref);
      }
    }
    if (!refs.size) return { removed: 0, amount: 0 };
    const { data: res, error } = await db().rpc("clear_bank_payments_for_loans", {
      p_client: c.clientId,
      p_refs: [...refs],
    });
    if (error) throw new Error(error.message);
    const row = (Array.isArray(res) ? res[0] : res) as { removed: number; amount: number } | null;
    const removed = row?.removed ?? 0;
    const amount = Number(row?.amount ?? 0);
    return { removed, amount };
  });
