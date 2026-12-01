// Per-company switch for downloading Insights data (profilex_settings.downloads_allowed,
// migrations/20261129_insights_downloads_switch.sql). Off → every Insights download is refused
// by the server: borrower/lookup PDFs, CIBIL report files, the Lookup-by-Loan-ID Excel (and
// requests for it). Viewing on screen is unaffected. Superadmins set it on the company page.
import { createServerFn } from "@tanstack/react-start";
import { z, tokenSchema, idSchema } from "./schemas";
import { getSupabaseAdmin, verifyCaller, verifySuperadminCaller } from "./supabase-admin.server";
import { requireService } from "./service-pause.server";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- column newer than generated types
const db = () => getSupabaseAdmin() as any;

export async function insightsDownloadsAllowed(clientId: string): Promise<boolean> {
  const { data, error } = await db()
    .from("profilex_settings")
    .select("downloads_allowed")
    .eq("client_id", clientId)
    .maybeSingle();
  // No settings row = nothing switched off (the column defaults to true). A read error (column
  // missing) also keeps today's behaviour rather than breaking every download.
  if (error || !data) return true;
  return data.downloads_allowed !== false;
}

export const INSIGHTS_DOWNLOADS_OFF =
  "Downloading Insights data is switched off for your company. Contact SamvadX to turn it on.";

export async function requireInsightsDownloads(clientId: string): Promise<void> {
  await requireService(clientId, "downloads");
  if (!(await insightsDownloadsAllowed(clientId))) throw new Error(INSIGHTS_DOWNLOADS_OFF);
}

/** For the browser, to hide download buttons. The server checks again on every download. */
export const getMyInsightsDownloads = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ accessToken: tokenSchema }).parse(d))
  .handler(async ({ data }): Promise<{ allowed: boolean }> => {
    const c = await verifyCaller(data.accessToken);
    if (!c) return { allowed: false };
    return { allowed: await insightsDownloadsAllowed(c.clientId) };
  });

export const getCompanyInsightsDownloads = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, clientId: idSchema }).parse(d),
  )
  .handler(async ({ data }): Promise<{ allowed: boolean }> => {
    const s = await verifySuperadminCaller(data.accessToken);
    if (!s) throw new Error("Not authenticated as superadmin");
    return { allowed: await insightsDownloadsAllowed(data.clientId) };
  });

export const setCompanyInsightsDownloads = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, clientId: idSchema, allowed: z.boolean() }).parse(d),
  )
  .handler(async ({ data }) => {
    const s = await verifySuperadminCaller(data.accessToken);
    if (!s) throw new Error("Not authenticated as superadmin");
    // Update, insert only if the company has no settings row (an upsert would reset the rest).
    const { data: existing } = await db()
      .from("profilex_settings")
      .update({ downloads_allowed: data.allowed })
      .eq("client_id", data.clientId)
      .select("client_id");
    if (!existing?.length) {
      const { error } = await db()
        .from("profilex_settings")
        .insert({ client_id: data.clientId, downloads_allowed: data.allowed, rate_card: {} });
      if (error) throw new Error(`Could not save (${error.message})`);
    }
    const { data: client } = await db()
      .from("clients")
      .select("company_name")
      .eq("id", data.clientId)
      .maybeSingle();
    // Imported here: superadmin-actions → profilex-actions → this file would be a cycle.
    const { logSuperadminActivity } = await import("./superadmin-actions.server");
    await logSuperadminActivity({
      superadminId: s.superadminId,
      action: "insights_downloads_changed",
      clientId: data.clientId,
      summary: `${data.allowed ? "Allowed" : "Stopped"} Insights downloads for ${client?.company_name ?? "a company"}`,
      detail: { allowed: data.allowed },
    });
    return { ok: true };
  });
