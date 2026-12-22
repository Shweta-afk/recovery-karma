// The server-side Revenue unlock check, used by getRevenueReport. Kept apart from
// revenue-lock.server.ts (which the Revenue page imports) so nothing here reaches the browser.
import { getSupabaseAdmin } from "./supabase-admin.server";
import { unlockTokenValid } from "./page-lock-crypto.server";
import { REVENUE_LOCKED } from "./revenue-lock";

const PAGE = "revenue";

export async function storedRevenueHash(): Promise<string | null> {
  // Newer than the generated Database types.
  const admin = getSupabaseAdmin() as unknown as {
    from: (t: string) => {
      select: (c: string) => {
        eq: (
          k: string,
          v: string,
        ) => {
          maybeSingle: () => PromiseLike<{
            data: { password_hash: string } | null;
            error: { message: string } | null;
          }>;
        };
      };
    };
  };
  const { data, error } = await admin
    .from("superadmin_page_locks")
    .select("password_hash")
    .eq("page", PAGE)
    .maybeSingle();
  if (error) {
    console.error("[revenue-lock] read failed:", error.message);
    return null;
  }
  return data?.password_hash ?? null;
}

/** Throws REVENUE_LOCKED unless `token` is a live unlock for this superadmin. */
export async function requireRevenueUnlock(token: string | undefined, superadminId: string) {
  const key = await storedRevenueHash();
  if (!key || !unlockTokenValid(token, key, superadminId)) throw new Error(REVENUE_LOCKED);
}
