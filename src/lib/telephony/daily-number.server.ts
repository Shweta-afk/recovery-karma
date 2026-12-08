// Daily fresh number (user, 2026-12-08). Each company with a daily-rotation set (telephony_dids
// .rotation, given by a superadmin on Numbers & Lines) gets ONE of those numbers as its fresh
// Manual Dial number each day; the others make no outgoing calls that day. This job picks it from
// 07:30 IST and tells the company's admins. Picking rule: pickRotationNumber (did-rules.ts).
//
// Runs every minute, so it also covers a restart, a company switched on mid-day, and today's
// number being rested by hand (another is picked within a minute). Single server instance
// (railway.json numReplicas 1); the update is conditional, so a second run can't pick twice.
import { getSupabaseAdmin } from "../supabase-admin.server";
import { getTelephonyProvider } from "./index";
import { didUsage, loadCompanyDids } from "./guard.server";
import { didHealth, istDayKeyOf, pickRotationNumber, type DidHealth } from "./did-rules";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- columns newer than generated types
const db = () => getSupabaseAdmin() as any;

/** "079 6926 3734" */
function shown(n: string): string {
  return n.length === 10 ? `0${n.slice(0, 2)} ${n.slice(2, 6)} ${n.slice(6)}` : n;
}

const START_MINUTE_IST = 7 * 60 + 30;
const END_MINUTE_IST = 20 * 60;

/** Companies already warned today that no number was ready (logged once per company per day). */
const warned = new Set<string>();

export interface RotationResult {
  clientId: string;
  number: string | null;
  reason: string;
}

/** Make sure every company with a daily set has today's fresh number. */
export async function rotateDailyNumbers(now = new Date()): Promise<RotationResult[]> {
  const { data, error } = await db()
    .from("telephony_dids")
    .select("client_id")
    .eq("rotation", true)
    .eq("status", "assigned");
  if (error) {
    // Before 20261208_daily_rotation_numbers.sql there is nothing to rotate.
    if (error.code === "42703" || /rotation/.test(error.message ?? "")) return [];
    throw error;
  }
  const clients = [
    ...new Set(((data ?? []) as Array<{ client_id: string }>).map((r) => r.client_id)),
  ];
  const today = istDayKeyOf(now);
  const requirePrefix = getTelephonyProvider().name === "skycrm";
  const out: RotationResult[] = [];
  for (const clientId of clients) {
    try {
      out.push(await rotateCompany(clientId, today, requirePrefix, now));
    } catch (e) {
      console.warn(`[daily-number] ${clientId} failed, will retry:`, e);
    }
  }
  return out;
}

async function rotateCompany(
  clientId: string,
  today: string,
  requirePrefix: boolean,
  now: Date,
): Promise<RotationResult> {
  const dids = await loadCompanyDids(clientId);
  // Spam check: a number's 7-day pick-up rate against the company's average (didHealth).
  const health = new Map<string, DidHealth>();
  try {
    const usage = await didUsage(
      dids.map((d) => d.id),
      now,
    );
    let calls = 0;
    let answered = 0;
    for (const u of usage.values()) {
      calls += u.calls7d;
      answered += u.answered7d;
    }
    const companyRate = calls ? answered / calls : 0;
    for (const d of dids) {
      const u = usage.get(d.id);
      if (u) health.set(d.id, didHealth({ ...u, companyRate }));
    }
  } catch (e) {
    console.warn(`[daily-number] usage unreadable for ${clientId}, picking without it:`, e);
  }

  const pick = pickRotationNumber({ dids, clientId, health, requirePrefix, now });
  if (!pick.did) {
    const key = `${clientId}:${today}`;
    if (pick.reason === "none_ready" && !warned.has(key)) {
      warned.add(key);
      console.warn(
        `[daily-number] ${clientId}: no daily number ready today (all rested or flagged)`,
      );
    }
    return { clientId, number: null, reason: pick.reason };
  }
  if (pick.reason === "already_today")
    return { clientId, number: pick.did.number, reason: pick.reason };

  // Conditional: only if it isn't already marked for today (a parallel run would find 0 rows).
  const { data: claimed, error } = await db()
    .from("telephony_dids")
    .update({ rotation_active_on: today, updated_at: now.toISOString() })
    .eq("id", pick.did.id)
    .eq("rotation", true)
    .or(`rotation_active_on.is.null,rotation_active_on.neq.${today}`)
    .select("id");
  if (error) throw error;
  if (!claimed?.length) return { clientId, number: pick.did.number, reason: "already_today" };

  console.log(`[daily-number] ${clientId}: fresh number today ${pick.did.number}`);
  await tellAdmins(clientId, pick.did.number).catch((e) =>
    console.warn(`[daily-number] admins of ${clientId} not told:`, e),
  );
  return { clientId, number: pick.did.number, reason: "picked" };
}

async function tellAdmins(clientId: string, number: string): Promise<void> {
  const { data, error } = await db()
    .from("agents")
    .select("id")
    .eq("client_id", clientId)
    .eq("role", "admin")
    .not("is_active", "is", false);
  if (error) throw error;
  const ids = ((data ?? []) as Array<{ id: string }>).map((r) => r.id);
  if (!ids.length) return;
  const { error: insErr } = await db()
    .from("notifications")
    .insert(
      ids.map((id) => ({
        client_id: clientId,
        to_agent_id: id,
        from_name: "SamvadX",
        message: `Today's fresh calling number is ${shown(number)}. Agents can choose it for a call on Manual Dial ("Use today's fresh number").`,
      })),
    );
  if (insErr) throw insErr;
}

const g = globalThis as unknown as { __samvadxDailyNumbers?: ReturnType<typeof setInterval> };

/** Every minute between 07:30 and 20:00 IST. Never from a development server (live data). */
export function startDailyNumbers(): void {
  if (g.__samvadxDailyNumbers || typeof setInterval === "undefined" || import.meta.env?.DEV) return;
  let running = false;
  g.__samvadxDailyNumbers = setInterval(() => {
    const ist = new Date(Date.now() + 330 * 60_000);
    const minute = ist.getUTCHours() * 60 + ist.getUTCMinutes();
    if (running || minute < START_MINUTE_IST || minute >= END_MINUTE_IST) return;
    running = true;
    void rotateDailyNumbers()
      .catch((e) => console.warn("[daily-number] failed, will retry:", e))
      .finally(() => (running = false));
  }, 60_000);
  g.__samvadxDailyNumbers.unref?.();
}
