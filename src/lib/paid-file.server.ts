// The daily bank paid file is the CURRENT state (user, 2026-11-29): for every loan it lists,
// the bank-reported payments from earlier files are replaced by this file's. Agents/managers
// have no DELETE on payments under RLS, so the clear step runs here with the service role,
// after checking the caller and that every debtor is in a portfolio of the caller's company.
import { createServerFn } from "@tanstack/react-start";
import { z, tokenSchema, idSchema } from "./schemas";
import { getSupabaseAdmin, verifyCaller } from "./supabase-admin.server";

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
    const { data: pf } = await db()
      .from("portfolios")
      .select("id")
      .eq("id", data.portfolioId)
      .eq("client_id", c.clientId)
      .maybeSingle();
    if (!pf) throw new Error("Portfolio not found");
    let removed = 0;
    let amount = 0;
    for (let i = 0; i < data.debtorIds.length; i += 200) {
      const chunk = data.debtorIds.slice(i, i + 200);
      // Only debtors of THIS portfolio — the browser's list can only narrow.
      const { data: own } = await db()
        .from("debtors")
        .select("id")
        .eq("portfolio_id", data.portfolioId)
        .in("id", chunk);
      const ids = ((own ?? []) as { id: string }[]).map((r) => r.id);
      if (!ids.length) continue;
      const { data: del, error } = await db()
        .from("payments")
        .delete()
        .eq("source", "bank_reported")
        .in("debtor_id", ids)
        .select("amount");
      if (error) throw new Error(error.message);
      removed += (del ?? []).length;
      amount += ((del ?? []) as { amount: number }[]).reduce((s, r) => s + Number(r.amount), 0);
    }
    return { removed, amount };
  });
