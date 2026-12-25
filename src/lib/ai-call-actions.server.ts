// Superadmin → AI Calls (pilot, 2026-12-07). Test calls go to SARVAM_PILOT_NUMBERS; demo calls
// (user, 2026-12-25) to any number whose owner agreed to one. Companies see nothing of this yet, and never the vendor's name.
import { createServerFn } from "@tanstack/react-start";
import { z, tokenSchema, idSchema } from "./schemas";
import { getSupabaseAdmin, verifySuperadminCaller } from "./supabase-admin.server";
import { todayIstKey } from "./date-filter";
import { logSuperadminActivity } from "./superadmin-actions.server";
import {
  NoAiCredit,
  listAiCalls,
  placeAiCall,
  requireSarvamConfig,
  sarvamConfig,
  type AiCallRow,
} from "./ai-agent/sarvam.server";
import { AI_LANGUAGE_CODES } from "./ai-agent/languages";
import {
  AI_REFUSAL_MESSAGE,
  DEMO_CALLS_A_DAY,
  aiCallVariables,
  phoneForms,
} from "./ai-agent/sarvam-rules";
import { loanDetailsWords } from "./ai-agent/loan-details";
import { aiNumbers } from "./ai-agent/test-people.server";
import { normalisePhone } from "./telephony/guard-rules";
import { aiIsOn, allAiSettings } from "./ai-agent/settings.server";

async function requireSuperadmin(token: string) {
  const caller = await verifySuperadminCaller(token);
  if (!caller) throw new Error("Superadmins only.");
  return caller;
}

export interface AiCallsOverview {
  configured: boolean;
  missing: string[];
  pilotNumbers: string[];
  tableMissing: boolean;
  companies: { id: string; name: string }[];
  calls: (AiCallRow & { companyName: string })[];
}

/** A demo carries a made-up loan: never to somebody who has a real one on SamvadX, whichever company
 *  holds it, and never more than a day's worth. */
async function assertDemoAllowed(phone: string): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- ai_calls is newer than the types
  const db = getSupabaseAdmin() as any;
  const forms = phoneForms(phone);
  const [first, second, today] = await Promise.all([
    db.from("debtors").select("id").in("phone_primary", forms).limit(1),
    db.from("debtors").select("id").in("phone_alternate", forms).limit(1),
    db
      .from("ai_calls")
      .select("id", { count: "exact", head: true })
      .eq("dial_mode", "demo")
      .gte("created_at", `${todayIstKey()}T00:00:00+05:30`),
  ]);
  if (first.error || second.error || today.error)
    throw new Error("Could not check this number. Please try again.");
  if (first.data?.length || second.data?.length)
    throw new Error("This number belongs to a borrower on SamvadX, so it can't get a demo call.");
  if ((today.count ?? 0) >= DEMO_CALLS_A_DAY)
    throw new Error(`Today's ${DEMO_CALLS_A_DAY} demo calls are used up. Try again tomorrow.`);
}

const mask = (p: string) => `${p.slice(0, 2)}xxxxx${p.slice(-3)}`;

export const getAiCallsOverview = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ accessToken: tokenSchema }).parse(d))
  .handler(async ({ data }): Promise<AiCallsOverview> => {
    await requireSuperadmin(data.accessToken);
    const cfg = sarvamConfig();
    // Before the migration is applied there are none: the page still opens and says so.
    const known = await allAiSettings().catch(() => new Map());
    const [{ rows, tableMissing }, { data: clients }] = await Promise.all([
      listAiCalls(100),
      getSupabaseAdmin()
        .from("clients")
        .select("id, company_name")
        .in("id", [...known.keys()])
        .is("closed_at", null)
        .order("company_name"),
    ]);
    const companies = ((clients ?? []) as { id: string; company_name: string }[]).map((c) => ({
      id: c.id,
      name: c.company_name,
    }));
    const names = new Map(companies.map((c) => [c.id, c.name]));
    return {
      configured: cfg.ok,
      missing: cfg.ok ? [] : cfg.missing,
      pilotNumbers: cfg.ok ? [...cfg.config.pilotNumbers].map(mask) : [],
      tableMissing,
      companies,
      calls: rows.map((r) => ({
        ...r,
        phone: mask(r.phone),
        companyName: names.get(r.client_id) ?? "—",
      })),
    };
  });

export const startAiTestCall = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        clientId: idSchema,
        phone: z.string().trim().min(10).max(16),
        language: z.enum(AI_LANGUAGE_CODES),
        borrowerName: z.string().trim().min(1).max(100),
        lenderName: z.string().trim().min(1).max(100),
        amountDue: z.number().finite().nonnegative().max(100_000_000).nullable(),
        settlementOffer: z.number().finite().positive().max(100_000_000).nullable(),
        // May be missing: a page opened before the deploy that added it doesn't send it, and every
        // call from such a page was refused (2026-12-16).
        principalOutstanding: z
          .number()
          .finite()
          .positive()
          .max(1_000_000_000)
          .nullable()
          .default(null),
        dueDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .nullable(),
        loanReference: z.string().trim().max(60).nullable(),
        purpose: z.enum(["reminder", "overdue", "broken_ptp"]),
        humanAvailable: z.boolean(),
        loanAmount: z.number().finite().positive().max(1_000_000_000).nullable().default(null),
        emi: z.number().finite().positive().max(100_000_000).nullable().default(null),
        /** The person expects this call. Needed for any phone that isn't on the test list. */
        agreed: z.boolean().default(false),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireSuperadmin(data.accessToken);
    if (!(await aiIsOn(data.clientId))) throw new Error(AI_REFUSAL_MESSAGE.company_off);
    const { data: client } = await getSupabaseAdmin()
      .from("clients")
      .select("id, company_name")
      .eq("id", data.clientId)
      .maybeSingle();
    if (!client) throw new Error("Company not found.");
    const known = await aiNumbers(data.clientId, requireSarvamConfig().pilotNumbers);
    const outsider = !known.has(normalisePhone(data.phone));
    if (outsider) {
      if (!data.agreed)
        throw new Error("Tick that this person knows about the demo call and agreed to it.");
      await assertDemoAllowed(data.phone);
    }
    const variables = aiCallVariables(
      {
        borrowerName: data.borrowerName,
        lenderName: data.lenderName,
        agencyName: (client as { company_name: string }).company_name,
        amountDue: data.amountDue,
        dueDate: data.dueDate,
        settlementOffer: data.settlementOffer,
        principalOutstanding: data.principalOutstanding,
        loanReference: data.loanReference,
        language: data.language,
        purpose: data.purpose,
        humanAvailable: data.humanAvailable,
        // Only with an agent version that knows it (docs/AI_AGENT_INSTRUCTIONS.md).
        loanDetails:
          process.env.SARVAM_LOAN_DETAILS === "on"
            ? loanDetailsWords({
                product: null,
                emi: data.emi,
                amountDue: data.amountDue,
                extra: { "Loan Amount": data.loanAmount },
              })
            : undefined,
      },
      todayIstKey(),
    );
    const result = await placeAiCall({
      clientId: data.clientId,
      phone: data.phone,
      language: data.language,
      variables,
      startedBy: caller.name || caller.email,
      demo: true,
    }).catch((e: unknown) => {
      throw e instanceof NoAiCredit
        ? new Error("The AI's calling credit has run out. Top it up, then try again.")
        : e;
    });
    await logSuperadminActivity({
      superadminId: caller.superadminId,
      action: "ai_test_call",
      clientId: data.clientId,
      summary: `AI ${outsider ? "demo" : "test"} call placed to ${mask(normalisePhone(data.phone))} (${data.language})`,
      detail: { aiCallId: result.id },
    });
    return result;
  });
