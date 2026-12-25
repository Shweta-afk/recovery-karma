// Server actions around the shared SkyCRM account: per-company settings and extension assignment
// (superadmin), the do-not-call list (company users), and the agent-side SkyCRM calls —
// disposition sync, inbound queue presence, and the incoming-call screen pop.
import { createServerFn } from "@tanstack/react-start";
import { createClient } from "@supabase/supabase-js";
import { z, tokenSchema, idSchema, noteSchema } from "./schemas";
import { getSupabaseAdmin, verifyCaller, verifySuperadminCaller } from "./supabase-admin.server";
import { logSuperadminActivity } from "./superadmin-actions.server";
import { getTelephonyProvider } from "./telephony";
import {
  borrowerCalledElsewhere,
  debtorByPhone,
  doNotCallSet,
  insertInboundLedger,
  ledgerByProviderCallId,
  loadChannelState,
  loadTelephonySettings,
  type LedgerRow,
} from "./telephony/guard.server";
import { skycrmCallbackDatetime, skycrmSubDisposition } from "./telephony/skycrm-disposition";
import { copyRingTimeToCallLogs, copyTalkTimeToCallLogs } from "./telephony/talk-time";
import { evaluateCall, normalisePhone, type TelephonySettingsRow } from "./telephony/guard-rules";
import {
  callControlRequest,
  callControlSucceeded,
  mobileTarget,
  type CallTarget,
} from "./telephony/call-control";
import { shareError, type TrunkSettings } from "./telephony/channel-plan";
import { groupMissedCalls } from "./telephony/missed-calls";
import { isOutboundAnswered, MISSED_STATUS_FILTER } from "./telephony/incoming-calls";
import { parsePredictiveQueue } from "./telephony/predictive-rules";
import { endWrapUp, MAX_WRAP_UP_MS, startWrapUp } from "./telephony/wrap-up";
import { recordingMarker } from "./telephony/recording-marker";
import { turnLogin, type TurnLogin } from "./telephony/webrtc/turn-credentials.server";
import {
  extensionLoginMoves,
  skycrmPassword,
  skycrmUserLevel,
  skycrmUsername,
} from "./telephony/skycrm-users";
import { forgetSkycrmCredentials } from "./telephony/skycrm-credentials.server";
import { enforceRateLimit } from "./rate-limit.server";
import {
  createSkycrmUser,
  loginSkycrmUser,
  sendCallControl,
  startCallMonitor,
  pauseQueue,
  registerQueue,
  sendDisposition,
  skycrmDispositionFor,
  unpauseQueue,
} from "./telephony/skycrm-provider";

// telephony_settings / do_not_call / telephony_calls / agents.agent_extension are not in
// database.types.ts until `bun run gen:types` runs after 20260926_skycrm_telephony.sql.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = () => getSupabaseAdmin() as any;

const timeSchema = z.string().regex(/^\d{2}:\d{2}$/);
const extensionSchema = z
  .string()
  .trim()
  .regex(/^\d{3,6}$/, "Extensions are 3–6 digits");

async function requireCaller(accessToken: string) {
  const caller = await verifyCaller(accessToken);
  if (!caller) throw new Error("Not authenticated");
  return caller;
}

async function requireSuperadmin(accessToken: string) {
  const caller = await verifySuperadminCaller(accessToken);
  if (!caller) throw new Error("Not authenticated as superadmin");
  return caller;
}

// ─── Superadmin: company telephony settings + extensions ─────────────────────────

export interface CompanyTelephony {
  provider: string;
  settings: (TelephonySettingsRow & { channel_reserved: number }) | null;
  trunk: TrunkSettings;
  /** Lines guaranteed to every OTHER company — the trunk is shared */
  otherCompaniesReserved: number;
  /** Open outbound calls for this company right now. */
  activeOutbound: number;
  /** This company's phone numbers (empty until 20261026 is applied). */
  numbers: Array<{
    number: string;
    use: string;
    label: string | null;
    vendorQueue: string | null;
    restingUntil: string | null;
  }>;
  agents: Array<{
    id: string;
    name: string;
    email: string;
    role: string;
    extension: string | null;
    /** Their SkyCRM user, if SamvadX has tried to create one (never the password). */
    skycrmUser: {
      username: string;
      status: "created" | "failed";
      error: string | null;
      lastLoginAt: string | null;
      lastLoginError: string | null;
    } | null;
  }>;
  /** Teams and their own Productive Dial queue (one per team since 2026-11-23). Null queue = the
   *  team's Productive Dial rings the agent first, one line at a time. Empty before the migration. */
  teams: Array<{ id: string; name: string; agents: number; queue: string | null }>;
}

/** Teams of a company with their Productive Dial queue and active agent count. */
async function loadTeamQueues(clientId: string): Promise<CompanyTelephony["teams"]> {
  const { data, error } = await db()
    .from("teams")
    .select("id, name, predictive_queue")
    .eq("client_id", clientId)
    .order("name");
  if (error) return []; // column missing: 20261123_team_predictive_queues.sql not applied yet
  const teams = (data ?? []) as { id: string; name: string; predictive_queue: string | null }[];
  if (!teams.length) return [];
  const { data: members } = await db()
    .from("team_agents")
    .select("team_id, agents!inner(is_active, role)")
    .in(
      "team_id",
      teams.map((t) => t.id),
    );
  const count = new Map<string, number>();
  for (const m of (members ?? []) as {
    team_id: string;
    agents: { is_active: boolean | null; role: string } | null;
  }[]) {
    if (m.agents?.is_active === false || m.agents?.role !== "agent") continue;
    count.set(m.team_id, (count.get(m.team_id) ?? 0) + 1);
  }
  return teams.map((t) => ({
    id: t.id,
    name: t.name,
    agents: count.get(t.id) ?? 0,
    queue: t.predictive_queue,
  }));
}

/**
 * Give a team its own Productive Dial queue, or take it away (null). Superadmin only. A queue
 * belongs to one team platform-wide (unique index) and never to another company's company-level
 * queue: two teams on one queue would mix their lenders' borrowers.
 */
export const setTeamPredictiveQueue = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        clientId: idSchema,
        teamId: idSchema,
        queue: z.string().trim().max(10).nullable(),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireSuperadmin(data.accessToken);
    const parsed = parsePredictiveQueue(data.queue);
    if (!parsed.ok) throw new Error(parsed.message);
    const queue = parsed.queue;
    if (queue) {
      const [{ data: otherTeam }, { data: otherCompany }] = await Promise.all([
        db()
          .from("teams")
          .select("id, name, client_id")
          .eq("predictive_queue", queue)
          .neq("id", data.teamId)
          .limit(1),
        db()
          .from("telephony_settings")
          .select("client_id")
          .eq("predictive_queue", queue)
          .neq("client_id", data.clientId)
          .limit(1),
      ]);
      const t = (otherTeam ?? [])[0] as { name: string; client_id: string } | undefined;
      if (t) {
        throw new Error(
          t.client_id === data.clientId
            ? `Queue ${queue} already belongs to the team "${t.name}". Each team needs its own.`
            : `Queue ${queue} is used by another company.`,
        );
      }
      if ((otherCompany ?? []).length)
        throw new Error(`Queue ${queue} is used by another company.`);
    }
    const { data: team, error } = await db()
      .from("teams")
      .update({ predictive_queue: queue })
      .eq("id", data.teamId)
      .eq("client_id", data.clientId)
      .select("name")
      .maybeSingle();
    if (error) {
      if (/predictive_queue/.test(error.message ?? "") && /column/.test(error.message ?? ""))
        throw new Error(
          "Team queues need migrations/20261123_team_predictive_queues.sql applied first.",
        );
      if (error.code === "23505")
        throw new Error(`Queue ${queue} already belongs to another team.`);
      throw new Error(`Could not save the team's queue (${error.message})`);
    }
    if (!team) throw new Error("That team isn't in this company.");
    await logSuperadminActivity({
      superadminId: caller.superadminId,
      action: "team_predictive_queue_set",
      clientId: data.clientId,
      summary: queue
        ? `Productive Dial queue ${queue} given to team "${(team as { name: string }).name}"`
        : `Productive Dial queue removed from team "${(team as { name: string }).name}"`,
      detail: { teamId: data.teamId, queue },
    });
    return { queue };
  });

export const getCompanyTelephony = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, clientId: idSchema }).parse(d),
  )
  .handler(async ({ data }): Promise<CompanyTelephony> => {
    await requireSuperadmin(data.accessToken);
    const [settings, state, nums, agents, skyUsers] = await Promise.all([
      loadTelephonySettings(data.clientId),
      loadChannelState(),
      db()
        .from("telephony_dids")
        .select("number, use, label, vendor_queue, resting_until")
        .eq("client_id", data.clientId)
        .order("number"),
      db()
        .from("agents")
        .select("id, name, email, role, agent_extension, is_active")
        .eq("client_id", data.clientId)
        .order("name"),
      // Empty until 20261105_skycrm_users.sql is applied.
      db()
        .from("skycrm_users")
        .select("agent_id, username, status, last_error, last_login_at, last_login_error")
        .eq("client_id", data.clientId),
    ]);
    if (agents.error) throw new Error(`Could not load users (${agents.error.message})`);
    type SkyRow = {
      agent_id: string;
      username: string;
      status: "created" | "failed";
      last_error: string | null;
      last_login_at: string | null;
      last_login_error: string | null;
    };
    const skyByAgent = new Map<
      string,
      NonNullable<CompanyTelephony["agents"][number]["skycrmUser"]>
    >(
      ((skyUsers.error ? [] : skyUsers.data) ?? []).map((u: SkyRow) => [
        u.agent_id,
        {
          username: u.username,
          status: u.status,
          error: u.last_error,
          lastLoginAt: u.last_login_at,
          lastLoginError: u.last_login_error,
        },
      ]),
    );
    const me = state.companies.find((c) => c.clientId === data.clientId);
    const teams = await loadTeamQueues(data.clientId);
    return {
      teams,
      provider: getTelephonyProvider().name,
      settings: settings ? { ...settings, channel_reserved: me?.reserved ?? 0 } : null,
      trunk: state.trunk,
      otherCompaniesReserved: state.companies
        .filter((c) => c.clientId !== data.clientId && c.enabled)
        .reduce((sum, c) => sum + c.reserved, 0),
      activeOutbound: me?.activeOutbound ?? 0,
      numbers: ((nums.error ? [] : nums.data) ?? []).map(
        (n: {
          number: string;
          use: string;
          label: string | null;
          vendor_queue: string | null;
          resting_until: string | null;
        }) => ({
          number: n.number,
          use: n.use,
          label: n.label,
          vendorQueue: n.vendor_queue,
          restingUntil: n.resting_until,
        }),
      ),
      agents: (
        agents.data as Array<{
          id: string;
          name: string;
          email: string;
          role: string;
          agent_extension: string | null;
          is_active: boolean | null;
        }>
      )
        .filter((a) => a.is_active !== false)
        .map((a) => ({
          id: a.id,
          name: a.name,
          email: a.email,
          role: a.role,
          extension: a.agent_extension,
          skycrmUser: skyByAgent.get(a.id) ?? null,
        })),
    };
  });

/**
 * Create a SkyCRM user for every active person in a company who doesn't have one yet (or whose
 * last attempt failed). SkyCRM asked for this so they can count users (2026-11-05). One at a time,
 * since their API crashes on duplicates rather than answering cleanly. Username rules:
 * telephony/skycrm-users.ts. A failed attempt keeps the same username and password for the retry.
 */
/** Move each company login named after an extension to whoever holds that extension now
 *  (extensionLoginMoves). Best effort: a failure is logged, never thrown. */
async function adoptExtensionLogins(clientId: string): Promise<number> {
  const [logins, people] = await Promise.all([
    db().from("skycrm_users").select("agent_id, username, client_id").eq("client_id", clientId),
    db()
      .from("agents")
      .select("id, agent_extension, client_id, is_active")
      .eq("client_id", clientId),
  ]);
  if (logins.error || people.error) return 0;
  const moves = extensionLoginMoves(
    ((logins.data ?? []) as Array<{ agent_id: string; username: string; client_id: string }>).map(
      (l) => ({ agentId: l.agent_id, username: l.username, clientId: l.client_id }),
    ),
    (
      (people.data ?? []) as Array<{
        id: string;
        agent_extension: string | null;
        client_id: string;
        is_active: boolean | null;
      }>
    ).map((a) => ({
      id: a.id,
      extension: a.agent_extension,
      clientId: a.client_id,
      isActive: a.is_active !== false,
    })),
  );
  let moved = 0;
  for (const m of moves) {
    const { error } = await db()
      .from("skycrm_users")
      .update({ agent_id: m.toAgentId })
      .eq("agent_id", m.fromAgentId)
      .eq("username", m.username);
    if (error) console.warn(`[skycrm-users] login ${m.username} not moved: ${error.message}`);
    else {
      moved++;
      forgetSkycrmCredentials(m.username);
    }
  }
  return moved;
}

export const createSkycrmUsers = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, clientId: idSchema }).parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireSuperadmin(data.accessToken);
    // An extension that changed hands keeps its SkyCRM login; don't try to create it twice.
    await adoptExtensionLogins(data.clientId);
    const [{ data: people, error }, existing] = await Promise.all([
      db()
        .from("agents")
        .select("id, name, role, agent_extension, is_active")
        .eq("client_id", data.clientId),
      db()
        .from("skycrm_users")
        .select("agent_id, username, password, status")
        .eq("client_id", data.clientId),
    ]);
    if (error) throw new Error(`Could not load users (${error.message})`);
    if (existing.error) {
      throw new Error("SkyCRM users table is missing — apply 20261105_skycrm_users.sql first");
    }
    const prior = new Map<string, { username: string; password: string; status: string }>(
      (existing.data ?? []).map(
        (r: { agent_id: string; username: string; password: string; status: string }) => [
          r.agent_id,
          r,
        ],
      ),
    );

    const results: Array<{ name: string; username: string; ok: boolean; detail?: string }> = [];
    for (const p of (people ?? []) as Array<{
      id: string;
      name: string | null;
      role: string;
      agent_extension: string | null;
      is_active: boolean | null;
    }>) {
      if (p.is_active === false) continue;
      const before = prior.get(p.id);
      if (before?.status === "created") continue;
      const username =
        before?.username ??
        skycrmUsername({ id: p.id, name: p.name, extension: p.agent_extension });
      const password = before?.password ?? skycrmPassword();
      const userLevel = skycrmUserLevel(p.role);
      // Saved BEFORE the call, so a crash mid-way can't leave a SkyCRM user whose password we lost.
      const saved = await db().from("skycrm_users").upsert(
        {
          agent_id: p.id,
          client_id: data.clientId,
          username,
          password,
          user_level: userLevel,
          status: "failed",
          last_error: "creating…",
          attempted_at: new Date().toISOString(),
        },
        { onConflict: "agent_id" },
      );
      if (saved.error) {
        results.push({
          name: p.name ?? username,
          username,
          ok: false,
          detail: saved.error.message,
        });
        continue;
      }
      const res = await createSkycrmUser({ name: username, password, userLevel });
      await db()
        .from("skycrm_users")
        .update(
          res.ok
            ? { status: "created", last_error: null, created_at: new Date().toISOString() }
            : { status: "failed", last_error: res.detail },
        )
        .eq("agent_id", p.id);
      results.push({
        name: p.name ?? username,
        username,
        ok: res.ok,
        detail: res.ok ? undefined : res.detail,
      });
    }

    const created = results.filter((r) => r.ok).length;
    if (results.length) {
      await logSuperadminActivity({
        superadminId: caller.superadminId,
        action: "skycrm_users_created",
        clientId: data.clientId,
        summary: `Created ${created} of ${results.length} SkyCRM users`,
        detail: {
          results: results.map((r) => ({
            username: r.username,
            ok: r.ok,
            detail: r.detail ?? null,
          })),
        },
      });
    }
    return { created, failed: results.length - created, results };
  });

export const saveCompanyTelephony = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        clientId: idSchema,
        enabled: z.boolean(),
        seatLimit: z.number().int().min(0).max(100000).nullable(),
        /** The most lines this company may use at once. */
        channelLimit: z.number().int().min(0).max(1000),
        /** Lines it always gets, whatever other companies are doing. */
        channelReserved: z.number().int().min(0).max(1000),
        inboundDid: z.string().trim().max(20).nullable(),
        inboundQueue: z.string().trim().max(50).nullable(),
        /** SkyCRM queue for predictive (Productive) dialling. Left out = unchanged. */
        predictiveQueue: z.string().trim().max(10).nullable().optional(),
        /** Managers may place calls themselves. Left out = unchanged. */
        managersCanCall: z.boolean().optional(),
        callWindowStart: timeSchema,
        callWindowEnd: timeSchema,
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireSuperadmin(data.accessToken);
    if (data.callWindowStart < "08:00" || data.callWindowEnd > "20:00") {
      throw new Error("Calling hours must stay within 08:00–20:00 IST.");
    }
    if (data.callWindowStart >= data.callWindowEnd) {
      throw new Error("The calling window must start before it ends.");
    }
    const predictive =
      data.predictiveQueue === undefined ? undefined : parsePredictiveQueue(data.predictiveQueue);
    if (predictive && !predictive.ok) throw new Error(predictive.message);

    const state = await loadChannelState();
    const othersReserved = state.companies
      .filter((c) => c.clientId !== data.clientId && c.enabled)
      .reduce((s, c) => s + c.reserved, 0);
    const allocError = shareError({
      trunk: state.trunk,
      reserved: data.enabled ? data.channelReserved : 0,
      max: data.channelLimit,
      othersReserved,
    });
    if (allocError) throw new Error(allocError);

    if (data.seatLimit !== null) {
      const { count } = await db()
        .from("agents")
        .select("id", { count: "exact", head: true })
        .eq("client_id", data.clientId)
        .not("agent_extension", "is", null);
      if ((count ?? 0) > data.seatLimit) {
        throw new Error(
          `${count} users already have extensions. Remove some before lowering the limit to ${data.seatLimit}.`,
        );
      }
    }

    const row = {
      client_id: data.clientId,
      enabled: data.enabled,
      seat_limit: data.seatLimit,
      channel_limit: data.channelLimit,
      channel_reserved: data.channelReserved,
      inbound_did: data.inboundDid || null,
      inbound_queue: data.inboundQueue || null,
      call_window_start: data.callWindowStart,
      call_window_end: data.callWindowEnd,
      ...(data.managersCanCall === undefined ? {} : { managers_can_call: data.managersCanCall }),
      ...(predictive?.ok ? { predictive_queue: predictive.queue } : {}),
      updated_at: new Date().toISOString(),
    };
    let { error } = await db().from("telephony_settings").upsert(row, { onConflict: "client_id" });
    if (error && /channel_reserved/.test(error.message ?? "")) {
      if (data.channelReserved > 0) {
        throw new Error(
          "Guaranteed lines need migrations/20261026_telephony_dids_channels.sql applied first.",
        );
      }
      const { channel_reserved: _drop, ...legacy } = row;
      ({ error } = await db()
        .from("telephony_settings")
        .upsert(legacy, { onConflict: "client_id" }));
    }
    if (error && /predictive_queue/.test(error.message ?? "")) {
      if (predictive?.ok && predictive.queue) {
        throw new Error(
          "A predictive queue needs migrations/20261117_predictive_dialing.sql applied first.",
        );
      }
      const { predictive_queue: _drop, ...legacy } = row as typeof row & {
        predictive_queue?: string | null;
      };
      ({ error } = await db()
        .from("telephony_settings")
        .upsert(legacy, { onConflict: "client_id" }));
    }
    if (error) throw new Error(`Could not save telephony settings (${error.message})`);

    await logSuperadminActivity({
      superadminId: caller.superadminId,
      action: "telephony_settings_set",
      clientId: data.clientId,
      summary: `Telephony ${data.enabled ? "enabled" : "disabled"}: ${data.channelReserved} guaranteed / ${data.channelLimit} most lines, ${data.seatLimit ?? "unlimited"} extensions, ${data.callWindowStart}–${data.callWindowEnd} IST`,
      detail: { ...row, updated_at: null },
    });
    return { ok: true };
  });

export const setAgentExtension = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        clientId: idSchema,
        agentId: idSchema,
        extension: extensionSchema.nullable(),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireSuperadmin(data.accessToken);
    const { data: agent } = await db()
      .from("agents")
      .select("id, name, agent_extension")
      .eq("id", data.agentId)
      .eq("client_id", data.clientId)
      .maybeSingle();
    if (!agent) throw new Error("That user is not in this company");
    const prior = agent as { name: string; agent_extension: string | null };

    if (
      data.extension &&
      (await import("./ai-agent/bridge.server")).aiExtensions().has(data.extension)
    )
      throw new Error(
        `Extension ${data.extension} is used by the AI. Giving it to a person would stop every AI call.`,
      );
    if (data.extension && !prior.agent_extension) {
      const settings = await loadTelephonySettings(data.clientId);
      if (settings?.seat_limit != null) {
        const { count } = await db()
          .from("agents")
          .select("id", { count: "exact", head: true })
          .eq("client_id", data.clientId)
          .not("agent_extension", "is", null);
        if ((count ?? 0) >= settings.seat_limit) {
          throw new Error(
            `This company has used all ${settings.seat_limit} of its extensions. Raise the limit first.`,
          );
        }
      }
    }

    const { error } = await db()
      .from("agents")
      .update({ agent_extension: data.extension })
      .eq("id", data.agentId);
    if (error) {
      if (error.code === "23505") {
        throw new Error(`Extension ${data.extension} is already assigned to another user.`);
      }
      throw new Error(`Could not set the extension (${error.message})`);
    }
    // The extension's SkyCRM login (named after it) moves with it to the new holder.
    if (data.extension) await adoptExtensionLogins(data.clientId);

    await logSuperadminActivity({
      superadminId: caller.superadminId,
      action: "agent_extension_set",
      clientId: data.clientId,
      summary: data.extension
        ? `Assigned extension ${data.extension} to ${prior.name}`
        : `Removed extension ${prior.agent_extension ?? ""} from ${prior.name}`,
      detail: {
        agentId: data.agentId,
        extension: { from: prior.agent_extension, to: data.extension },
      },
    });
    return { ok: true };
  });

/** The caller's own company settings (read-only view for admins). */
export const getMyTelephony = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ accessToken: tokenSchema }).parse(d))
  .handler(async ({ data }) => {
    const caller = await requireCaller(data.accessToken);
    return {
      provider: getTelephonyProvider().name,
      settings: await loadTelephonySettings(caller.clientId),
    };
  });

// ─── Company users: do-not-call list ─────────────────────────────────────────────

export interface DoNotCallEntry {
  id: string;
  phone: string;
  reason: string | null;
  debtorId: string | null;
  debtorName: string | null;
  addedBy: string | null;
  createdAt: string;
}

export const listDoNotCall = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, search: z.string().max(20).optional() }).parse(d),
  )
  .handler(async ({ data }): Promise<DoNotCallEntry[]> => {
    const caller = await requireCaller(data.accessToken);
    if (caller.role === "agent") throw new Error("Only managers and admins can view this list");
    let query = db()
      .from("do_not_call")
      .select("id, phone, reason, debtor_id, created_at, debtors(name), agents(name)")
      .eq("client_id", caller.clientId)
      .order("created_at", { ascending: false })
      .limit(500);
    const digits = (data.search ?? "").replace(/\D/g, "");
    if (digits) query = query.like("phone", `%${digits}%`);
    const { data: rows, error } = await query;
    if (error) throw new Error(`Could not load the do-not-call list (${error.message})`);
    return (
      rows as Array<{
        id: string;
        phone: string;
        reason: string | null;
        debtor_id: string | null;
        created_at: string;
        debtors: { name: string } | null;
        agents: { name: string } | null;
      }>
    ).map((r) => ({
      id: r.id,
      phone: r.phone,
      reason: r.reason,
      debtorId: r.debtor_id,
      debtorName: r.debtors?.name ?? null,
      addedBy: r.agents?.name ?? null,
      createdAt: r.created_at,
    }));
  });

/** Which of these numbers are on the caller's company do-not-call list — returns only the
 *  matches, as 10-digit numbers, so an agent learns nothing beyond the numbers they asked about.
 *  Progressive Dial uses it to leave blocked borrowers out of a run before dialling. */
export const checkDoNotCall = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, phones: z.array(z.string().max(20)).max(2000) }).parse(d),
  )
  .handler(async ({ data }): Promise<string[]> => {
    const caller = await requireCaller(data.accessToken);
    enforceRateLimit(`dnc-check:${caller.authUserId}`, 60, 60_000);
    return [...(await doNotCallSet(caller.clientId, data.phones))];
  });

/** Progressive Dial asks before each call: is a teammate calling this borrower, or did they in the
 *  last half hour? (An agent and their manager can dial the same queue, 2026-12-23.) */
export const isCalledElsewhere = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, debtorId: idSchema }).parse(d),
  )
  .handler(async ({ data }): Promise<boolean> => {
    const caller = await requireCaller(data.accessToken);
    enforceRateLimit(`called-elsewhere:${caller.authUserId}`, 300, 60_000);
    return borrowerCalledElsewhere(caller.clientId, data.debtorId, caller.agentId);
  });

/** Any user in the company may add a number (an agent marks it when the borrower asks). */
export const addDoNotCall = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        phone: z.string().max(20).optional(),
        debtorId: idSchema.optional(),
        reason: noteSchema.optional(),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireCaller(data.accessToken);
    let phone = data.phone ? normalisePhone(data.phone) : "";
    if (data.debtorId) {
      const { data: debtor } = await db()
        .from("debtors")
        .select("id, phone_primary")
        .eq("id", data.debtorId)
        .eq("client_id", caller.clientId)
        .maybeSingle();
      if (!debtor) throw new Error("That account is not in your company");
      if (!phone)
        phone = normalisePhone((debtor as { phone_primary: string | null }).phone_primary ?? "");
    }
    if (phone.length !== 10) throw new Error("Enter a valid 10-digit phone number");

    const { error } = await db()
      .from("do_not_call")
      .upsert(
        {
          client_id: caller.clientId,
          phone,
          debtor_id: data.debtorId ?? null,
          reason: data.reason?.trim() || null,
          added_by: caller.agentId,
        },
        { onConflict: "client_id,phone", ignoreDuplicates: true },
      );
    if (error) throw new Error(`Could not add the number (${error.message})`);
    return { ok: true, phone };
  });

export const removeDoNotCall = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ accessToken: tokenSchema, id: idSchema }).parse(d))
  .handler(async ({ data }) => {
    const caller = await requireCaller(data.accessToken);
    if (caller.role !== "admin") throw new Error("Only an admin can remove a number from the list");
    const { error } = await db()
      .from("do_not_call")
      .delete()
      .eq("id", data.id)
      .eq("client_id", caller.clientId);
    if (error) throw new Error(`Could not remove the number (${error.message})`);
    return { ok: true };
  });

// ─── Agent: SkyCRM disposition sync, queue presence, incoming calls ──────────────

const isSkycrm = () => getTelephonyProvider().name === "skycrm";

/** Mirror the agent's saved outcome into SkyCRM's disposition_api. Best-effort: our call_logs
 *  row is the record of truth, so a vendor failure is logged, not surfaced. */
export const reportDisposition = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        /** The call's id when the screen knew it. Without one, the caller's latest call to
         *  `phone` (last 12 h) is used — about a third of calls reached the disposition with no
         *  id, and none of those were sent to SkyCRM before 2026-11-05. */
        providerCallId: z.string().min(1).max(200).optional(),
        phone: z.string().max(20).optional(),
        outcome: z.string().min(1).max(40),
        reason: z.string().max(200).optional(),
        remark: z.string().max(1000).optional(),
        followUpDate: z.string().max(10).optional(),
        followUpTime: z.string().max(8).optional(),
        /** Older clients sent a ready-made "YYYY-MM-DD HH:MM:SS". */
        callbackAt: z.string().max(40).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireCaller(data.accessToken);
    if (!isSkycrm()) return { ok: true, skipped: true };
    let ledger = data.providerCallId ? await ledgerByProviderCallId(data.providerCallId) : null;
    if (!ledger && data.phone && caller.agentId)
      ledger = await latestCallTo(caller.agentId, data.phone);
    if (
      !ledger ||
      ledger.client_id !== caller.clientId ||
      !ledger.agent_handle ||
      !ledger.remote_phone
    ) {
      return { ok: false, skipped: true };
    }
    const callback =
      skycrmCallbackDatetime(data.followUpDate, data.followUpTime) ??
      skycrmCallbackDatetime(data.callbackAt?.slice(0, 10), data.callbackAt?.slice(11));
    // SkyCRM shows caller_name as "Agent Name" on its Quality page; until 2026-11-12 we sent the
    // ledger id there, so their reports listed long codes. The agent who took the call, by name.
    const agentName = await agentDisplayName(ledger.agent_id ?? caller.agentId);
    try {
      await sendDisposition({
        extension: ledger.agent_handle,
        phone_number: ledger.remote_phone,
        caller_name: (agentName || ledger.agent_handle).slice(0, 100),
        disposition: skycrmDispositionFor(data.outcome),
        sub_disposition: skycrmSubDisposition(data.outcome, data.reason),
        remark: (data.remark ?? "").slice(0, 500),
        // Always present: their view may read the key directly.
        callback_datetime: callback ?? "",
        direction: ledger.direction === "inbound" ? "Inbound" : "Outbound",
      });
      return { ok: true };
    } catch (err) {
      console.warn(
        "[reportDisposition] SkyCRM disposition sync failed:",
        err instanceof Error ? err.message : String(err),
      );
      return { ok: false };
    }
  });

/** The agent pressed End on the browser phone itself, which drops their leg without going through
 *  hangupCall. Marks their latest call, so Disconnected By doesn't read as the customer. */
export const markAgentEndedCall = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ accessToken: tokenSchema }).parse(d))
  .handler(async ({ data }) => {
    const caller = await requireCaller(data.accessToken);
    if (!caller.agentId) return { ok: false };
    const since = new Date(Date.now() - 2 * 3600_000).toISOString();
    const { data: latest } = await db()
      .from("telephony_calls")
      .select("id")
      .eq("agent_id", caller.agentId)
      .gte("started_at", since)
      .order("started_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!latest) return { ok: false };
    const { error } = await db()
      .from("telephony_calls")
      .update({ ended_by: "agent" })
      .eq("id", (latest as { id: string }).id);
    return { ok: !error };
  });

/** Copy a call's talk time from the ledger onto its call log, for when the provider's final event
 *  arrived before the agent saved the disposition (a later event copies it itself). Server-side
 *  because agents can neither read the ledger nor UPDATE call_logs. */
export const syncCallLogTalkTime = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, providerCallId: z.string().min(1).max(200) }).parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireCaller(data.accessToken);
    const ledger = await ledgerByProviderCallId(data.providerCallId);
    if (!ledger || ledger.client_id !== caller.clientId) return { ok: false };
    await copyTalkTimeToCallLogs(db(), data.providerCallId, ledger.status, ledger.duration_seconds);
    await copyRingTimeToCallLogs(db(), data.providerCallId, ledger);
    // The recording too, when it was stored BEFORE this disposition was saved. The importer links
    // a recording only to a call log that already exists, so a disposition saved after the copy
    // (now ~45-90 s after the call) never got one, and its Feedback File row had no recording
    // link although the recording was stored (6-10% of connected calls, 22-25 Nov 2026).
    const { data: rec } = await db()
      .from("telephony_calls")
      .select("id, recording_object")
      .eq("id", ledger.id)
      .maybeSingle();
    if ((rec as { recording_object: string | null } | null)?.recording_object) {
      await db()
        .from("call_logs")
        .update({ recording_url: recordingMarker(ledger.id) })
        .eq("provider_call_id", data.providerCallId)
        .is("recording_url", null);
    }
    return { ok: true };
  });

/** The caller's most recent call (last 12 h) to this number, from the call ledger. */
async function latestCallTo(agentId: string, phone: string): Promise<LedgerRow | null> {
  const digits = phone.replace(/\D/g, "").slice(-10);
  if (digits.length !== 10) return null;
  const since = new Date(Date.now() - 12 * 3600_000).toISOString();
  const { data } = await db()
    .from("telephony_calls")
    .select(
      "id, client_id, agent_id, provider_call_id, direction, agent_handle, remote_phone, vendor_callid, status, answered_at, ended_at",
    )
    .eq("agent_id", agentId)
    .ilike("remote_phone", `%${digits}`)
    .gte("started_at", since)
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data as LedgerRow | null) ?? null;
}

async function agentDisplayName(agentId: string | null): Promise<string | null> {
  if (!agentId) return null;
  const { data } = await db().from("agents").select("name").eq("id", agentId).maybeSingle();
  return (data as { name: string | null } | null)?.name?.trim() || null;
}

async function callerExtension(agentId: string | null): Promise<string | null> {
  if (!agentId) return null;
  const { data } = await db()
    .from("agents")
    .select("agent_extension")
    .eq("id", agentId)
    .maybeSingle();
  return (data as { agent_extension: string | null } | null)?.agent_extension?.trim() || null;
}

/** Available → join the company's inbound queue and unpause; anything else → pause, so the
 *  softphone doesn't ring while the agent is on break. No-op off SkyCRM or with no queue set. */
export const setQueuePresence = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, available: z.boolean() }).parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireCaller(data.accessToken);
    if (!isSkycrm()) return { ok: true, skipped: "provider" as const };
    const [extension, settings] = await Promise.all([
      callerExtension(caller.agentId),
      loadTelephonySettings(caller.clientId),
    ]);
    if (!extension || !settings?.enabled || !settings.inbound_queue) {
      return { ok: true, skipped: "not_configured" as const };
    }
    try {
      if (data.available) {
        await registerQueue(extension, settings.inbound_queue);
        await unpauseQueue(extension);
      } else {
        await pauseQueue(extension);
      }
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[setQueuePresence] ${msg}`);
      throw new Error("Could not update your inbound call status. Try again.");
    }
  });

/** Server timers that end a wrap-up by themselves (MAX_WRAP_UP_MS), per extension. */
const wrapUpTimers = new Map<string, ReturnType<typeof setTimeout>>();

async function resumeAfterWrapUp(extension: string): Promise<void> {
  const t = wrapUpTimers.get(extension);
  if (t) clearTimeout(t);
  wrapUpTimers.delete(extension);
  endWrapUp(extension);
  if (isSkycrm()) await unpauseQueue(extension);
}

/**
 * Wrap-up for the caller's own extension (2026-11-25): on from a Productive Dial call ending
 * until its disposition is saved. On = paused in SkyCRM, so the next borrower waiting in the
 * queue isn't put through over the open disposition form, and Productive Dial rings nobody for
 * this agent (wrap-up.ts). Ends by itself after MAX_WRAP_UP_MS.
 */
export const setWrapUp = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, wrapping: z.boolean() }).parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireCaller(data.accessToken);
    const extension = await callerExtension(caller.agentId);
    if (!extension) return { ok: true, skipped: "no_extension" as const };
    try {
      if (data.wrapping) {
        startWrapUp(extension);
        const old = wrapUpTimers.get(extension);
        if (old) clearTimeout(old);
        const timer = setTimeout(() => {
          void resumeAfterWrapUp(extension).catch((err: unknown) =>
            console.warn(`[wrap-up] auto-resume ${extension} failed:`, err),
          );
        }, MAX_WRAP_UP_MS);
        timer.unref?.();
        wrapUpTimers.set(extension, timer);
        if (isSkycrm()) await pauseQueue(extension);
      } else {
        await resumeAfterWrapUp(extension);
      }
      return { ok: true };
    } catch (err) {
      // Best effort: a failed pause must not block the agent's disposition.
      console.warn(`[wrap-up] ${data.wrapping ? "pause" : "resume"} ${extension}:`, err);
      return { ok: false };
    }
  });

/** What the browser phone needs to register the caller's own extension through our gateway
 *  (infra/sip-gateway). Null `login` says why there is none, so the UI can show it.
 *  The SIP password reaches the browser only here, only for the caller's own extension; the
 *  extensions share one password today, so SKYCRM_SIP_PASSWORD is a single server setting. */
export type WebphoneLogin =
  | {
      login: {
        wssUrl: string;
        domain: string;
        extension: string;
        password: string;
        displayName: string;
        /** TURN relay into the tunnel, when TURN_SECRET + TURN_URLS are set (turn-credentials). */
        iceServers: TurnLogin["iceServers"];
        iceTransportPolicy?: TurnLogin["iceTransportPolicy"];
      };
    }
  | { login: null; reason: "provider" | "not_enabled" | "no_extension" | "not_configured" };

// SkyCRM wants each agent's own SkyCRM user logged in while they work (Login API, 2026-11-05), so
// it can see who is active. Done when the agent's browser phone connects (it re-reads its login
// every 2 minutes), at most once per LOGIN_EVERY_MS per extension, in the background — a refusal
// never stops the phone. The outcome is kept on skycrm_users and shown on the superadmin card.
const LOGIN_EVERY_MS = 30 * 60_000;
const lastSkycrmLogin = new Map<string, number>();

async function keepSkycrmUserLoggedIn(agentId: string, extension: string): Promise<void> {
  const last = lastSkycrmLogin.get(extension) ?? 0;
  if (Date.now() - last < LOGIN_EVERY_MS) return;
  lastSkycrmLogin.set(extension, Date.now());
  const res = await loginSkycrmUser(extension);
  if (!res.ok && res.detail === "no SkyCRM user for this extension") return;
  if (!res.ok) {
    console.warn(`[skycrm-login] ${extension}: ${res.detail}`);
    lastSkycrmLogin.set(extension, Date.now() - LOGIN_EVERY_MS + 5 * 60_000); // retry in 5 min
  }
  await db()
    .from("skycrm_users")
    .update(
      res.ok
        ? { last_login_at: new Date().toISOString(), last_login_error: null }
        : { last_login_error: res.detail.slice(0, 300) },
    )
    .eq("agent_id", agentId);
}

export const getMyWebphoneLogin = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ accessToken: tokenSchema }).parse(d))
  .handler(async ({ data }): Promise<WebphoneLogin> => {
    const caller = await requireCaller(data.accessToken);
    if (!isSkycrm()) return { login: null, reason: "provider" };
    const [extension, settings] = await Promise.all([
      callerExtension(caller.agentId),
      loadTelephonySettings(caller.clientId),
    ]);
    if (!settings?.enabled) return { login: null, reason: "not_enabled" };
    if (!extension) return { login: null, reason: "no_extension" };
    const wssUrl = process.env.SKYCRM_WSS_URL?.trim();
    const domain = process.env.SKYCRM_SIP_DOMAIN?.trim();
    const password = process.env.SKYCRM_SIP_PASSWORD;
    if (!wssUrl || !domain || !password) {
      console.warn(
        "[getMyWebphoneLogin] missing:",
        ["SKYCRM_WSS_URL", "SKYCRM_SIP_DOMAIN", "SKYCRM_SIP_PASSWORD"].filter(
          (k) => !process.env[k],
        ),
      );
      return { login: null, reason: "not_configured" };
    }
    if (caller.agentId) {
      void keepSkycrmUserLoggedIn(caller.agentId, extension).catch((err) =>
        console.warn("[skycrm-login] failed:", err instanceof Error ? err.message : String(err)),
      );
    }
    const turn = turnLogin(extension, {
      secret: process.env.TURN_SECRET,
      urls: process.env.TURN_URLS,
    });
    return {
      login: {
        wssUrl,
        domain,
        extension,
        password,
        displayName: extension,
        iceServers: turn?.iceServers ?? [],
        ...(turn ? { iceTransportPolicy: turn.iceTransportPolicy } : {}),
      },
    };
  });

/**
 * An incoming call that rang this agent's browser phone and was not answered. SkyCRM's inbound
 * webhook events have never reached us (0 inbound ledger rows as of 2026-11-12), so the phone
 * reports the miss itself: it goes in the ledger as an ended inbound call, which is what the
 * "Missed calls" card lists (with Call back) and what clears once anyone calls the number back.
 */
export const logMissedInbound = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, phone: z.string().min(3).max(30) }).parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireCaller(data.accessToken);
    enforceRateLimit(`missed-inbound:${caller.authUserId}`, 30, 60_000);
    const extension = await callerExtension(caller.agentId);
    if (!caller.agentId || !extension) return { ok: false };
    const phone = normalisePhone(data.phone);
    if (phone.length !== 10) return { ok: false };
    const debtor = await debtorByPhone(caller.clientId, phone).catch(() => null);
    const row = await insertInboundLedger({
      clientId: caller.clientId,
      agentId: caller.agentId,
      provider: getTelephonyProvider().name,
      agentHandle: extension,
      remotePhone: phone,
      vendorCallId: `browser-${crypto.randomUUID()}`,
      debtorId: debtor?.id ?? null,
    });
    if (row) {
      await db()
        .from("telephony_calls")
        .update({ status: "no_answer", ended_at: new Date().toISOString() })
        .eq("id", row.id);
    }
    return { ok: !!row };
  });

/**
 * An incoming call this agent ANSWERED on the browser phone (2026-12-02). SkyCRM's inbound events
 * don't reach us, and until now only misses were recorded (logMissedInbound), so Incoming Calls
 * showed no answered call at all. The phone reports the answer here and the end through
 * endAnsweredInbound, so the ledger row carries answered time and talk seconds.
 */
export const logAnsweredInbound = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, phone: z.string().min(3).max(30) }).parse(d),
  )
  .handler(async ({ data }): Promise<{ id: string | null }> => {
    const caller = await requireCaller(data.accessToken);
    enforceRateLimit(`answered-inbound:${caller.authUserId}`, 30, 60_000);
    const extension = await callerExtension(caller.agentId);
    if (!caller.agentId || !extension) return { id: null };
    const phone = normalisePhone(data.phone);
    if (phone.length !== 10) return { id: null };
    const debtor = await debtorByPhone(caller.clientId, phone).catch(() => null);
    const row = await insertInboundLedger({
      clientId: caller.clientId,
      agentId: caller.agentId,
      provider: getTelephonyProvider().name,
      agentHandle: extension,
      remotePhone: phone,
      vendorCallId: `browser-${crypto.randomUUID()}`,
      debtorId: debtor?.id ?? null,
    });
    if (!row) return { id: null };
    const now = new Date().toISOString();
    await db()
      .from("telephony_calls")
      .update({ status: "connected", answered_at: now })
      .eq("id", row.id);
    return { id: row.id };
  });

/** The answered incoming call above is over: close its ledger row with the talk time. */
export const endAnsweredInbound = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, id: z.string().uuid() }).parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireCaller(data.accessToken);
    if (!caller.agentId) return { ok: false };
    const { data: row } = await db()
      .from("telephony_calls")
      .select("id, answered_at, status")
      .eq("id", data.id)
      .eq("client_id", caller.clientId)
      .eq("agent_id", caller.agentId)
      .eq("direction", "inbound")
      .maybeSingle();
    if (!row || row.status !== "connected") return { ok: false };
    const now = Date.now();
    const talk = row.answered_at
      ? Math.max(0, Math.round((now - Date.parse(row.answered_at)) / 1000))
      : null;
    await db()
      .from("telephony_calls")
      .update({
        status: "completed",
        ended_at: new Date(now).toISOString(),
        ...(talk != null ? { duration_seconds: talk } : {}),
      })
      .eq("id", row.id);
    return { ok: true };
  });

/** What the signed-in person may do with calling — the browser hides what the server refuses. */
export const getMyCallingAccess = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ accessToken: tokenSchema }).parse(d))
  .handler(async ({ data }): Promise<{ canCall: boolean }> => {
    const caller = await requireCaller(data.accessToken);
    if (caller.role !== "manager") return { canCall: caller.role === "agent" };
    const settings = await loadTelephonySettings(caller.clientId);
    return { canCall: !!settings?.managers_can_call };
  });

export interface MissedInboundEntry {
  id: string;
  at: string;
  phone: string | null;
  debtorName: string | null;
  loanReference: string | null;
  /** Someone in the company called the number after this missed call. */
  calledBack: boolean;
}

/** One agent's missed incoming calls (last 30 days) for Activity History. Agents get only their
 *  own; managers and admins any agent in their company. */
export const listMissedInboundForAgent = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, agentEmail: z.string().max(320) }).parse(d),
  )
  .handler(async ({ data }): Promise<MissedInboundEntry[]> => {
    const caller = await requireCaller(data.accessToken);
    const { data: agent } = await db()
      .from("agents")
      .select("id, client_id")
      .eq("email", data.agentEmail)
      .maybeSingle();
    const target = agent as { id: string; client_id: string } | null;
    if (!target || target.client_id !== caller.clientId) return [];
    if (caller.role === "agent" && target.id !== caller.agentId) return [];
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const { data: rows, error } = await db()
      .from("telephony_calls")
      .select("id, remote_phone, started_at, callback_done_at, debtors(name, loan_reference)")
      .eq("client_id", caller.clientId)
      .eq("agent_id", target.id)
      .eq("direction", "inbound")
      .is("answered_at", null)
      .or(MISSED_STATUS_FILTER)
      .not("ended_at", "is", null)
      .gte("started_at", since)
      .order("started_at", { ascending: false })
      .limit(500);
    if (error) return [];
    const missed = (rows ?? []) as Array<{
      id: string;
      remote_phone: string | null;
      started_at: string;
      callback_done_at: string | null;
      debtors: { name: string; loan_reference: string | null } | null;
    }>;
    // Called back = an outbound call from the company to that number, after the miss, that got through.
    const phones = [
      ...new Set(
        missed.map((r) => normalisePhone(r.remote_phone ?? "")).filter((p) => p.length === 10),
      ),
    ];
    const lastOut = new Map<string, string>();
    for (let i = 0; i < phones.length; i += 100) {
      const { data: out } = await db()
        .from("telephony_calls")
        .select("remote_phone, started_at, status, answered_at")
        .eq("client_id", caller.clientId)
        .eq("direction", "outbound")
        .gte("started_at", since)
        .or(
          phones
            .slice(i, i + 100)
            .map((p) => `remote_phone.like.%${p}`)
            .join(","),
        );
      for (const o of (out ?? []) as Array<{
        remote_phone: string | null;
        started_at: string;
        status: string | null;
        answered_at: string | null;
      }>) {
        // Only a call back that got through counts (an unanswered try leaves it pending).
        if (!isOutboundAnswered({ status: o.status, answeredAt: o.answered_at })) continue;
        const k = normalisePhone(o.remote_phone ?? "");
        if ((lastOut.get(k) ?? "") < o.started_at) lastOut.set(k, o.started_at);
      }
    }
    return missed.map((r) => {
      const k = normalisePhone(r.remote_phone ?? "");
      return {
        id: r.id,
        at: r.started_at,
        phone: r.remote_phone,
        debtorName: r.debtors?.name ?? null,
        loanReference: r.debtors?.loan_reference ?? null,
        calledBack: !!r.callback_done_at || (lastOut.get(k) ?? "") > r.started_at,
      };
    });
  });

export interface IncomingCall {
  providerCallId: string;
  phone: string | null;
  status: string;
  debtor: { id: string; name: string } | null;
  /** The borrower's own agent, when that isn't the person this call rang. */
  assignedTo: string | null;
  /** The number they dialled. */
  didNumber: string | null;
}

/** The caller's live inbound call, if any, with the matching account in their company.
 *  `poll: false` tells the browser to stop asking (no SkyCRM, or no extension to ring). */
export const getIncomingCall = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ accessToken: tokenSchema }).parse(d))
  .handler(async ({ data }): Promise<{ poll: boolean; call: IncomingCall | null }> => {
    const caller = await requireCaller(data.accessToken);
    if (!caller.agentId || !isSkycrm() || !(await callerExtension(caller.agentId))) {
      return { poll: false, call: null };
    }
    return { poll: true, call: await findIncomingCall(caller.clientId, caller.agentId) };
  });

async function findIncomingCall(clientId: string, agentId: string): Promise<IncomingCall | null> {
  {
    const caller = { clientId, agentId };
    const since = new Date(Date.now() - 15 * 60_000).toISOString();
    const query = (cols: string) =>
      db()
        .from("telephony_calls")
        .select(cols)
        .eq("client_id", caller.clientId)
        .eq("agent_id", caller.agentId)
        .eq("direction", "inbound")
        .is("ended_at", null)
        .gt("started_at", since)
        .order("started_at", { ascending: false })
        .limit(1)
        .maybeSingle();
    const first = await query("id, provider_call_id, remote_phone, status, did_number");
    // did_number arrives with 20261026_telephony_dids_channels.sql.
    const { data: row } = first.error
      ? await query("id, provider_call_id, remote_phone, status")
      : first;
    if (!row) return null;
    const call = row as {
      id: string;
      provider_call_id: string | null;
      remote_phone: string | null;
      status: string;
      did_number?: string | null;
    };

    const match = await debtorByPhone(caller.clientId, call.remote_phone).catch(() => null);
    let assignedTo: string | null = null;
    if (match?.assigned_agent_id && match.assigned_agent_id !== caller.agentId) {
      const { data: owner } = await db()
        .from("agents")
        .select("name")
        .eq("id", match.assigned_agent_id)
        .maybeSingle();
      assignedTo = (owner as { name: string } | null)?.name ?? null;
    }
    const debtor: IncomingCall["debtor"] = match ? { id: match.id, name: match.name } : null;
    return {
      providerCallId: call.provider_call_id ?? call.id,
      phone: call.remote_phone,
      status: call.status,
      debtor,
      assignedTo,
      didNumber: call.did_number ?? null,
    };
  }
}

// ─── Missed inbound calls → callbacks ───────────────────────────────────────────

/** Reads AS the caller, so RLS decides which borrowers they may see. */
function asCaller(accessToken: string) {
  const url = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  if (!url || !anonKey) throw new Error("This is not available right now.");
  const client = createClient(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return client as any;
}

export interface MissedCallEntry {
  phone: string;
  count: number;
  firstAt: string;
  lastAt: string;
  didNumber: string | null;
  debtor: {
    id: string;
    name: string;
    loanReference: string | null;
    assignedAgentName: string | null;
  } | null;
}

/**
 * Borrowers who called and reached nobody, not yet called back — last `days` days. Agents see
 * callers who are their own borrowers; managers and admins also see unknown numbers. Entries drop
 * off by themselves once anyone at the company calls the number (groupMissedCalls).
 */
export const listMissedCalls = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({ accessToken: tokenSchema, days: z.number().int().min(1).max(30).default(7) })
      .parse(d),
  )
  .handler(async ({ data }): Promise<{ ready: boolean; entries: MissedCallEntry[] }> => {
    const caller = await requireCaller(data.accessToken);
    const since = new Date(Date.now() - data.days * 86_400_000).toISOString();
    const { data: rows, error } = await db()
      .from("telephony_calls")
      .select("id, remote_phone, started_at, debtor_id, did_number")
      .eq("client_id", caller.clientId)
      .eq("direction", "inbound")
      .is("answered_at", null)
      .or(MISSED_STATUS_FILTER)
      .not("ended_at", "is", null)
      .is("callback_done_at", null)
      .gte("started_at", since)
      .order("started_at", { ascending: false })
      .limit(1000);
    if (error) {
      // debtor_id / callback_done_at arrive with 20261026_telephony_dids_channels.sql.
      return { ready: false, entries: [] };
    }
    const missed = (rows ?? []) as Array<{
      id: string;
      remote_phone: string | null;
      started_at: string;
      debtor_id: string | null;
      did_number: string | null;
    }>;
    const phones = [
      ...new Set(
        missed.map((r) => normalisePhone(r.remote_phone ?? "")).filter((p) => p.length === 10),
      ),
    ];
    if (!phones.length) return { ready: true, entries: [] };

    const outbound: Array<{ phone: string; startedAt: string; answered: boolean }> = [];
    for (let i = 0; i < phones.length; i += 100) {
      const ors = phones
        .slice(i, i + 100)
        .map((p) => `remote_phone.like.%${p}`)
        .join(",");
      const { data: out } = await db()
        .from("telephony_calls")
        .select("remote_phone, started_at, status, answered_at")
        .eq("client_id", caller.clientId)
        .eq("direction", "outbound")
        .gte("started_at", since)
        .or(ors)
        .limit(1000);
      for (const o of (out ?? []) as Array<{
        remote_phone: string;
        started_at: string;
        status: string | null;
        answered_at: string | null;
      }>) {
        outbound.push({
          phone: o.remote_phone,
          startedAt: o.started_at,
          answered: isOutboundAnswered({ status: o.status, answeredAt: o.answered_at }),
        });
      }
    }
    const groups = groupMissedCalls(
      missed.map((r) => ({
        id: r.id,
        phone: r.remote_phone ?? "",
        startedAt: r.started_at,
        debtorId: r.debtor_id,
        didNumber: r.did_number,
      })),
      outbound,
    );

    // Which of those borrowers this user may see — RLS, as the caller.
    const debtorIds = [...new Set(groups.map((g) => g.debtorId).filter(Boolean))] as string[];
    const visible = new Map<string, MissedCallEntry["debtor"]>();
    if (debtorIds.length) {
      const { data: ds } = await asCaller(data.accessToken)
        .from("debtors")
        .select("id, name, loan_reference, assigned_agent_id, agents:assigned_agent_id(name)")
        .in("id", debtorIds);
      for (const d of (ds ?? []) as Array<{
        id: string;
        name: string;
        loan_reference: string | null;
        assigned_agent_id: string | null;
        agents: { name: string } | null;
      }>) {
        // An agent's list is their own borrowers — a teammate's caller isn't theirs to call back.
        if (caller.role === "agent" && d.assigned_agent_id !== caller.agentId) continue;
        visible.set(d.id, {
          id: d.id,
          name: d.name,
          loanReference: d.loan_reference,
          assignedAgentName: d.agents?.name ?? null,
        });
      }
    }
    const seesUnknown = caller.role === "manager" || caller.role === "admin";
    const entries = groups.flatMap((g): MissedCallEntry[] => {
      const debtor = g.debtorId ? visible.get(g.debtorId) : undefined;
      if (g.debtorId ? !debtor : !seesUnknown) return [];
      return [
        {
          phone: g.phone,
          count: g.count,
          firstAt: g.firstAt,
          lastAt: g.lastAt,
          didNumber: g.didNumber,
          debtor: debtor ?? null,
        },
      ];
    });
    return { ready: true, entries };
  });

/** "Handled" without calling back through SamvadX (e.g. reached on another phone). */
export const dismissMissedCall = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, phone: z.string().trim().min(10).max(20) }).parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireCaller(data.accessToken);
    const last10 = normalisePhone(data.phone);
    if (last10.length !== 10) throw new Error("Not a phone number");
    if (caller.role === "agent") {
      const debtor = await debtorByPhone(caller.clientId, last10);
      if (!debtor || debtor.assigned_agent_id !== caller.agentId) {
        throw new Error("Only this borrower's agent or a manager can clear this missed call.");
      }
    }
    const { error } = await db()
      .from("telephony_calls")
      .update({ callback_done_at: new Date().toISOString(), callback_by: caller.agentId })
      .eq("client_id", caller.clientId)
      .eq("direction", "inbound")
      .is("answered_at", null)
      .or(MISSED_STATUS_FILTER)
      .is("callback_done_at", null)
      .like("remote_phone", `%${last10}`);
    if (error) throw new Error(`Could not update (${error.message})`);
    return { ok: true };
  });

// ─── Live call monitoring: listen / whisper / barge (2026-11-05) ─────────────────
/**
 * A manager or admin joins an agent's live call from the Live Calls board. Who may: whoever
 * can SEE that live call under their own RLS (live_calls_select — admins: their company;
 * managers: agents on their teams) — read as the caller, so the team rule is the database's,
 * not re-implemented here. SkyCRM then rings the caller's own extension; their browser phone
 * answers it (the board fires the dial-started event first). Stopping = hanging up that phone.
 */
/** People the caller can add to (or transfer) their call: everyone in the company with an
 *  extension except themselves — for an agent, only managers and admins (user, 2026-12-24). */
export const listCallTargets = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ accessToken: tokenSchema }).parse(d))
  .handler(async ({ data }) => {
    const caller = await requireCaller(data.accessToken);
    const { data: rows } = await db()
      .from("agents")
      .select("id, name, role, agent_extension, is_active")
      .eq("client_id", caller.clientId)
      .not("agent_extension", "is", null);
    return (
      (
        (rows ?? []) as {
          id: string;
          name: string | null;
          role: string;
          agent_extension: string | null;
          is_active: boolean | null;
        }[]
      )
        .filter(
          (r) => r.id !== caller.agentId && r.is_active !== false && r.agent_extension?.trim(),
        )
        // Agents may bring in only a manager or admin, never another agent (user, 2026-12-24).
        .filter((r) => caller.role !== "agent" || r.role === "manager" || r.role === "admin")
        .map((r) => ({
          name: r.name ?? r.agent_extension!.trim(),
          role: r.role,
          extension: r.agent_extension!.trim(),
        }))
        .sort((a, b) =>
          a.role === b.role ? a.name.localeCompare(b.name) : a.role === "agent" ? 1 : -1,
        )
    );
  });

/** Hold, add a person (conference), swap, merge, transfer — on the caller's OWN live call.
 *  The extension and call direction come from the server (agents table + call ledger), never the
 *  browser; an added extension must be in the caller's company, and an added mobile number goes
 *  through the same do-not-call list and calling window as any dial. */
export const controlMyCall = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        action: z.enum([
          "hold",
          "resume",
          "add",
          "threeway",
          "swap",
          "cancel_add",
          "complete_transfer",
          "remove_added",
        ]),
        targetExtension: z
          .string()
          .trim()
          .regex(/^\d{3,6}$/)
          .optional(),
        targetNumber: z.string().trim().max(20).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireCaller(data.accessToken);
    if (!isSkycrm()) throw new Error("Call controls are not available on this calling setup");
    enforceRateLimit(`call-control:${caller.authUserId}`, 30, 60_000);
    const myExtension = await callerExtension(caller.agentId);
    if (!myExtension) throw new Error("You need your own extension to use call controls");

    const since = new Date(Date.now() - 4 * 3600_000).toISOString();
    const { data: open } = await db()
      .from("telephony_calls")
      .select("id, direction")
      .eq("agent_id", caller.agentId)
      .is("ended_at", null)
      .gte("started_at", since)
      .order("started_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!open) throw new Error("You are not on a call right now");
    const direction =
      (open as { direction: string }).direction === "inbound" ? "inbound" : "outbound";

    let target: CallTarget | undefined;
    let targetLabel = "";
    if (data.action === "add") {
      if (data.targetExtension) {
        if (data.targetExtension === myExtension) throw new Error("That is your own extension");
        const { data: person } = await db()
          .from("agents")
          .select("name, client_id, role")
          .eq("agent_extension", data.targetExtension)
          .maybeSingle();
        if (!person || (person as { client_id: string }).client_id !== caller.clientId) {
          throw new Error("That extension is not in your company");
        }
        const role = (person as { role: string }).role;
        if (caller.role === "agent" && role !== "manager" && role !== "admin") {
          throw new Error("You can add only your manager to a call, not another agent.");
        }
        target = { extension: data.targetExtension };
        targetLabel = (person as { name: string | null }).name ?? data.targetExtension;
      } else if (data.targetNumber) {
        // An agent could pass the borrower to another agent's own mobile this way.
        if (caller.role === "agent")
          throw new Error("You can add only your manager to a call, not a phone number.");
        const number = mobileTarget(data.targetNumber);
        if (!number) throw new Error("Enter a 10-digit mobile number");
        const decision = evaluateCall({
          settings: await loadTelephonySettings(caller.clientId),
          provider: "skycrm",
          agentExtension: myExtension,
          onDoNotCall: (await doNotCallSet(caller.clientId, [number])).size > 0,
          now: new Date(),
        });
        if (!decision.ok) throw new Error(decision.message);
        target = { number };
        targetLabel = number;
      } else {
        throw new Error("Choose who to add to the call");
      }
    }

    const req = callControlRequest(data.action, { agentExtension: myExtension, direction, target });
    const res = await sendCallControl(req, myExtension);
    const ok = callControlSucceeded(res);
    const vendorMessage = String(res.message ?? res.Message ?? res.error ?? res.status ?? "").slice(
      0,
      160,
    );
    // Never logs the added mobile number.
    console.log(
      `[call-control] ext ${myExtension} ${data.action}${target && "extension" in target ? ` → ext ${target.extension}` : target ? " → a mobile number" : ""} (${direction}): ${ok ? "ok" : "refused"} ${vendorMessage}`,
    );
    if (!ok)
      throw new Error(`The calling service did not do it: ${vendorMessage || "no reason given"}`);
    return { ok: true, targetLabel, vendorMessage };
  });

export const monitorLiveCall = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        liveCallId: idSchema,
        mode: z.enum(["listen", "whisper", "barge"]),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireCaller(data.accessToken);
    if (caller.role !== "manager" && caller.role !== "admin") {
      throw new Error("Only managers and admins can listen in to calls");
    }
    if (!isSkycrm()) throw new Error("Listening in is not available on this calling setup");
    enforceRateLimit(`monitor:${caller.authUserId}`, 10, 60_000);

    const myExtension = await callerExtension(caller.agentId);
    if (!myExtension) {
      throw new Error("You need your own extension to listen in — ask SamvadX support for one");
    }

    // RLS decides whether this call is one the caller may see (their team / their company).
    const { data: live } = await asCaller(data.accessToken)
      .from("live_calls")
      .select("id, agent_id, ended_at")
      .eq("id", data.liveCallId)
      .maybeSingle();
    if (!live) throw new Error("Call not found");
    if (live.ended_at) throw new Error("This call has already ended");

    const { data: agent } = await db()
      .from("agents")
      .select("agent_extension, client_id, name")
      .eq("id", live.agent_id)
      .maybeSingle();
    const agentExtension = (agent?.agent_extension as string | null)?.trim();
    if (!agent || agent.client_id !== caller.clientId || !agentExtension) {
      throw new Error("This agent has no extension, so their call can't be joined");
    }
    if (agentExtension === myExtension) throw new Error("That is your own call");

    const res = await startCallMonitor(data.mode, myExtension, agentExtension);
    const vendorMessage = String(res.message ?? res.Message ?? "").slice(0, 120);
    console.log(
      `[monitor] ${caller.role} ext ${myExtension} → ${data.mode} on ext ${agentExtension}: ${vendorMessage}`,
    );
    return {
      ok: true,
      agentName: (agent.name as string | null) ?? agentExtension,
      myExtension,
      agentExtension,
      vendorMessage,
    };
  });
