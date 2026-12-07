// The borrower's calls from earlier uploads of the same loan (user report, 2026-12-07: Prince
// added 210 accounts to "AU BANK DEC"; 28 were loans carried over from "AU BANK NOV 2026", and
// their 403 earlier calls looked deleted). Calls are stored per debtor ROW and every upload makes
// new rows, so a carried-over loan's history sits on the old upload's rows — the profile and the
// in-call notes, which read the row's own calls, showed nothing. Nothing was ever deleted.
//
// Same rule as earlier lookups and the Feedback File: same loan ID AND the same borrower (phone
// or name). Read-only; the caller must be able to see the borrower (debtors_select AS the caller).
import { createServerFn } from "@tanstack/react-start";
import { createClient } from "@supabase/supabase-js";
import { z, tokenSchema, idSchema } from "./schemas";
import { getSupabaseAdmin, verifyCaller } from "./supabase-admin.server";
import { loanKey, sameLoanAndBorrower } from "./profilex/earlier-lookups";
import type { EarlierCall } from "./earlier-calls";

/** At most this many earlier calls come back, newest first. */
const MAX_EARLIER = 300;

export const getEarlierCalls = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, debtorId: idSchema }).parse(d),
  )
  .handler(async ({ data }): Promise<EarlierCall[]> => {
    const caller = await verifyCaller(data.accessToken);
    if (!caller) throw new Error("Your session has expired — please sign in again.");
    // Kept inside the handler (not exported helpers): this file is imported by browser code,
    // and only handler bodies are stripped from the client bundle.
    const url = process.env.SUPABASE_URL;
    const anonKey = process.env.SUPABASE_ANON_KEY;
    if (!url || !anonKey) return [];
    const asUser = createClient(url, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { headers: { Authorization: `Bearer ${data.accessToken}` } },
    });
    const { data: visible } = await asUser
      .from("debtors")
      .select("id")
      .eq("id", data.debtorId)
      .maybeSingle();
    if (!visible) return [];

    const admin = getSupabaseAdmin();
    const { data: me } = await admin
      .from("debtors")
      .select("id, client_id, name, phone_primary, loan_reference")
      .eq("id", data.debtorId)
      .maybeSingle();
    if (!me || me.client_id !== caller.clientId || !loanKey(me.loan_reference)) return [];
    const { data: rows, error: rErr } = await admin
      .from("debtors")
      .select("id, name, phone_primary, loan_reference, portfolio_id")
      .eq("client_id", caller.clientId)
      .neq("id", me.id)
      .ilike(
        "loan_reference",
        String(me.loan_reference)
          .trim()
          .replace(/[\\%_]/g, (c) => `\\${c}`),
      )
      .limit(200);
    if (rErr) throw new Error(`Could not load earlier calls (${rErr.message})`);
    const current = { loanReference: me.loan_reference, name: me.name, phone: me.phone_primary };
    const others = (rows ?? []).filter((r) =>
      sameLoanAndBorrower(current, {
        loanReference: r.loan_reference,
        name: r.name,
        phone: r.phone_primary,
      }),
    );
    if (others.length === 0) return [];

    const { data: logs, error } = await admin
      .from("call_logs")
      .select(
        "id, debtor_id, agent_id, outcome, outcome_reason, raw_notes, created_at, duration_seconds, dial_mode, call_type, promise_amount, promise_date",
      )
      .in(
        "debtor_id",
        others.map((r) => r.id),
      )
      .order("created_at", { ascending: false })
      .limit(MAX_EARLIER);
    if (error) throw new Error(`Could not load earlier calls (${error.message})`);
    if (!logs?.length) return [];

    const agentIds = [...new Set(logs.map((l) => l.agent_id).filter(Boolean))] as string[];
    const portfolioIds = [
      ...new Set(others.map((r) => r.portfolio_id).filter(Boolean)),
    ] as string[];
    const [{ data: agents }, { data: portfolios }] = await Promise.all([
      agentIds.length
        ? admin.from("agents").select("id, name").in("id", agentIds)
        : Promise.resolve({ data: [] as { id: string; name: string }[] }),
      portfolioIds.length
        ? admin.from("portfolios").select("id, name").in("id", portfolioIds)
        : Promise.resolve({ data: [] as { id: string; name: string }[] }),
    ]);
    const agentName = new Map((agents ?? []).map((a) => [a.id, a.name as string]));
    const portfolioName = new Map((portfolios ?? []).map((p) => [p.id, p.name as string]));
    const portfolioOf = new Map(others.map((r) => [r.id, r.portfolio_id as string | null]));

    return logs.map((l) => ({
      id: l.id,
      time: l.created_at ?? "",
      outcome: l.outcome ?? "",
      reason: l.outcome_reason ?? null,
      notes: l.raw_notes ?? "",
      agentName: (l.agent_id && agentName.get(l.agent_id)) || "",
      durationSeconds: l.duration_seconds ?? null,
      dialMode: l.dial_mode ?? null,
      callType: l.call_type ?? null,
      promiseAmount: l.promise_amount != null ? Number(l.promise_amount) : null,
      promiseDate: l.promise_date ?? null,
      portfolioName:
        portfolioName.get(portfolioOf.get(String(l.debtor_id)) ?? "") ?? "an earlier upload",
    }));
  });
