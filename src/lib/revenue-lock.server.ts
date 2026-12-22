// Superadmin -> Revenue is behind its own password (user, 2026-12-22). Being a superadmin is not
// enough: getRevenueReport refuses without a valid unlock token from unlockRevenue. The password
// lives only as a hash in server-only superadmin_page_locks; with no row, nobody can unlock.
import { z, tokenSchema } from "./schemas";
import { createServerFn } from "@tanstack/react-start";
import { getSupabaseAdmin, verifySuperadminCaller } from "./supabase-admin.server";
import { enforceRateLimit } from "./rate-limit.server";
import { logSuperadminActivity } from "./superadmin-actions.server";
import {
  checkPassword,
  hashPassword,
  makeUnlockToken,
  passwordProblem,
} from "./page-lock-crypto.server";
import { storedRevenueHash as storedHash } from "./revenue-unlock-check.server";

const PAGE = "revenue";

export const unlockRevenue = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, password: z.string().max(200) }).parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await verifySuperadminCaller(data.accessToken);
    if (!caller) throw new Error("Not authenticated as superadmin");
    enforceRateLimit(`revenue-unlock:${caller.superadminId}`, 5, 10 * 60_000);
    const key = await storedHash();
    if (!key) throw new Error("No Revenue password has been set yet.");
    const ok = checkPassword(data.password, key);
    void logSuperadminActivity({
      superadminId: caller.superadminId,
      action: ok ? "revenue_unlocked" : "revenue_unlock_failed",
      summary: ok ? "Opened Revenue with the password" : "Wrong Revenue password",
    });
    if (!ok) throw new Error("Wrong password.");
    return makeUnlockToken(key, caller.superadminId);
  });

export const changeRevenuePassword = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        current: z.string().max(200),
        next: z.string().max(200),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await verifySuperadminCaller(data.accessToken);
    if (!caller) throw new Error("Not authenticated as superadmin");
    enforceRateLimit(`revenue-unlock:${caller.superadminId}`, 5, 10 * 60_000);
    const key = await storedHash();
    if (!key || !checkPassword(data.current, key))
      throw new Error("The current password is wrong.");
    const problem = passwordProblem(data.next);
    if (problem) throw new Error(problem);
    const hash = hashPassword(data.next);
    const admin = getSupabaseAdmin() as unknown as {
      from: (t: string) => {
        update: (v: Record<string, unknown>) => {
          eq: (k: string, v: string) => PromiseLike<{ error: { message: string } | null }>;
        };
      };
    };
    const { error } = await admin
      .from("superadmin_page_locks")
      .update({
        password_hash: hash,
        updated_at: new Date().toISOString(),
        updated_by: caller.superadminId,
      })
      .eq("page", PAGE);
    if (error) throw new Error(error.message);
    void logSuperadminActivity({
      superadminId: caller.superadminId,
      action: "revenue_password_changed",
      summary: "Changed the Revenue password",
    });
    // The old password's unlocks are now void; hand back a fresh one.
    return makeUnlockToken(hash, caller.superadminId);
  });
