// Superadmin → Calling Tracker: every line, queue, number and extension the platform has, and
// who holds each. Read-only apart from the extension/queue ranges. Service role after
// verifySuperadminCaller; rules in telephony/calling-tracker.ts.
import { createServerFn } from "@tanstack/react-start";
import { z, tokenSchema } from "./schemas";
import { getSupabaseAdmin, verifySuperadminCaller } from "./supabase-admin.server";
import { logSuperadminActivity } from "./superadmin-actions.server";
import { loadChannelState } from "./telephony/guard.server";
import { isAssignable } from "./telephony/did-rules";
import {
  DEFAULT_EXTENSION_RANGE,
  DEFAULT_QUEUE_RANGE,
  buildExtensionSlots,
  buildQueueSlots,
  lineSummary,
  numberSummary,
  rangeError,
  type CompanyLineShare,
  type ExtensionSlot,
  type LineSummary,
  type NumberRange,
  type NumberSummary,
  type QueueSlot,
  type TrackerNumber,
} from "./telephony/calling-tracker";

// Tables outside database.types.ts until types are regenerated after the migration.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = () => getSupabaseAdmin() as any;

async function requireSuperadmin(accessToken: string) {
  const caller = await verifySuperadminCaller(accessToken);
  if (!caller) throw new Error("Not authenticated as superadmin");
  return caller;
}

export interface CallingTracker {
  extensionRange: NumberRange;
  queueRange: NumberRange;
  /** false until 20261218_calling_tracker_ranges.sql is applied: ranges are the defaults. */
  rangesSaved: boolean;
  lines: LineSummary;
  companyLines: Array<CompanyLineShare & { numbers: number; extensions: number; queues: number }>;
  queues: QueueSlot[];
  extensions: ExtensionSlot[];
  numbers: TrackerNumber[];
  numberSummary: NumberSummary;
}

async function loadRanges(): Promise<{
  extensionRange: NumberRange;
  queueRange: NumberRange;
  saved: boolean;
}> {
  const { data, error } = await db()
    .from("telephony_platform")
    .select("extension_from, extension_to, queue_from, queue_to")
    .maybeSingle();
  if (error || !data)
    return {
      extensionRange: DEFAULT_EXTENSION_RANGE,
      queueRange: DEFAULT_QUEUE_RANGE,
      saved: false,
    };
  const r = data as {
    extension_from: number;
    extension_to: number;
    queue_from: number;
    queue_to: number;
  };
  return {
    extensionRange: { from: r.extension_from, to: r.extension_to },
    queueRange: { from: r.queue_from, to: r.queue_to },
    saved: true,
  };
}

export const getCallingTracker = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ accessToken: tokenSchema }).parse(d))
  .handler(async ({ data }): Promise<CallingTracker> => {
    await requireSuperadmin(data.accessToken);
    const now = new Date();
    const [ranges, state, clientsRes, settingsRes, teamsRes, agentsRes, loginsRes, didsRes] =
      await Promise.all([
        loadRanges(),
        loadChannelState(),
        db().from("clients").select("id, company_name"),
        db().from("telephony_settings").select("client_id, predictive_queue, inbound_queue"),
        db()
          .from("teams")
          .select("name, client_id, predictive_queue")
          .not("predictive_queue", "is", null),
        db()
          .from("agents")
          .select("name, role, client_id, is_active, agent_extension")
          .not("agent_extension", "is", null),
        db().from("skycrm_users").select("username, client_id, agents(name)"),
        db()
          .from("telephony_dids")
          .select(
            "number, prefix, label, status, client_id, manual, rotation, ai_only, cooling_until",
          )
          .order("number"),
      ]);
    for (const r of [clientsRes, settingsRes, teamsRes, agentsRes, didsRes])
      if (r.error) throw new Error(`Could not load the tracker (${r.error.message})`);

    const nameOf = new Map(
      ((clientsRes.data ?? []) as Array<{ id: string; company_name: string }>).map((c) => [
        c.id,
        c.company_name,
      ]),
    );
    const company = (id: string | null) => (id ? (nameOf.get(id) ?? "Unknown company") : null);

    const teams = (
      (teamsRes.data ?? []) as Array<{ name: string; client_id: string; predictive_queue: string }>
    ).map((t) => ({
      queue: t.predictive_queue,
      team: t.name,
      company: company(t.client_id) as string,
    }));
    const settings = (settingsRes.data ?? []) as Array<{
      client_id: string;
      predictive_queue: string | null;
      inbound_queue: string | null;
    }>;
    const queues = buildQueueSlots(
      ranges.queueRange,
      teams,
      settings.map((s) => ({
        company: company(s.client_id) as string,
        predictiveQueue: s.predictive_queue,
        inboundQueue: s.inbound_queue,
      })),
    );

    const holders = (
      (agentsRes.data ?? []) as Array<{
        name: string;
        role: string;
        client_id: string;
        is_active: boolean;
        agent_extension: string;
      }>
    ).map((a) => ({
      ext: String(a.agent_extension).trim(),
      name: a.name,
      role: a.role,
      company: company(a.client_id) as string,
      active: a.is_active,
    }));
    // skycrm_users is optional (older databases): without it nobody shows a login.
    const logins = (
      loginsRes.error
        ? []
        : ((loginsRes.data ?? []) as Array<{
            username: string;
            client_id: string | null;
            agents: { name: string } | null;
          }>)
    ).map((l) => ({
      username: l.username,
      personName: l.agents?.name ?? null,
      company: company(l.client_id),
    }));
    const extensions = buildExtensionSlots(ranges.extensionRange, holders, logins);

    const numbers: TrackerNumber[] = (
      (didsRes.data ?? []) as Array<{
        number: string;
        prefix: string | null;
        label: string | null;
        status: string;
        client_id: string | null;
        manual: boolean | null;
        rotation: boolean | null;
        ai_only: boolean | null;
        cooling_until: string | null;
      }>
    ).map((d) => ({
      number: d.number,
      prefix: d.prefix,
      label: d.label,
      status: d.status,
      company: company(d.client_id),
      manual: !!d.manual,
      rotation: !!d.rotation,
      aiOnly: !!d.ai_only,
      assignable: isAssignable({ status: d.status as never, cooling_until: d.cooling_until }, now),
      coolingUntil: d.cooling_until,
    }));
    const numbersSummary = numberSummary(numbers);

    const shares: CompanyLineShare[] = state.companies
      .filter((c) => nameOf.has(c.clientId))
      .map((c) => ({
        company: nameOf.get(c.clientId) as string,
        enabled: c.enabled,
        max: c.max,
        reserved: c.reserved,
        activeOutbound: c.activeOutbound,
      }));
    const companyLines = shares
      .map((s) => ({
        ...s,
        numbers: numbersSummary.byCompany.find((b) => b.company === s.company)?.total ?? 0,
        extensions: extensions.filter((e) => e.status === "in_use" && e.company === s.company)
          .length,
        queues: queues.filter((q) =>
          q.uses.some((u) => u.company === s.company && u.kind === "team"),
        ).length,
      }))
      .sort((a, b) => b.max - a.max || a.company.localeCompare(b.company));

    return {
      extensionRange: ranges.extensionRange,
      queueRange: ranges.queueRange,
      rangesSaved: ranges.saved,
      lines: lineSummary(state.trunk, shares),
      companyLines,
      queues,
      extensions,
      numbers,
      numberSummary: numbersSummary,
    };
  });

const rangeSchema = z.object({ from: z.number().int(), to: z.number().int() });

export const saveTrackerRanges = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, extensions: rangeSchema, queues: rangeSchema }).parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireSuperadmin(data.accessToken);
    const problem = rangeError(data.extensions, "Extensions") ?? rangeError(data.queues, "Queues");
    if (problem) throw new Error(problem);
    const { error } = await db()
      .from("telephony_platform")
      .update({
        extension_from: data.extensions.from,
        extension_to: data.extensions.to,
        queue_from: data.queues.from,
        queue_to: data.queues.to,
        updated_at: new Date().toISOString(),
      })
      .eq("id", true);
    if (error) {
      if (/extension_from|queue_from|does not exist/.test(error.message ?? ""))
        throw new Error(
          "Saving ranges needs migrations/20261218_calling_tracker_ranges.sql applied first.",
        );
      throw new Error(error.message);
    }
    await logSuperadminActivity({
      superadminId: caller.superadminId,
      action: "calling_tracker_ranges",
      summary: `Extensions ${data.extensions.from}–${data.extensions.to}, queues ${data.queues.from}–${data.queues.to}`,
    });
    return { ok: true };
  });
