// Services a superadmin paused for a company (client_service_pauses, 20261201_company_controls.sql).
// Every server path for a service calls requireService before doing anything.
import { getSupabaseAdmin } from "./supabase-admin.server";
import { pausedMessage, type CompanyService } from "./company-controls";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- table newer than generated types
const db = () => getSupabaseAdmin() as any;

// Dialling checks on every call; keep the read off the hot path for half a minute.
const cache = new Map<string, { at: number; paused: Set<CompanyService> }>();
const TTL_MS = 30_000;

export function forgetPauses(clientId: string): void {
  cache.delete(clientId);
}

export async function pausedServices(clientId: string): Promise<Set<CompanyService>> {
  const hit = cache.get(clientId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.paused;
  const { data, error } = await db()
    .from("client_service_pauses")
    .select("service")
    .eq("client_id", clientId);
  // Table missing (code deployed ahead of the migration) = nothing paused.
  const paused = new Set<CompanyService>(
    error ? [] : ((data ?? []) as { service: CompanyService }[]).map((r) => r.service),
  );
  cache.set(clientId, { at: Date.now(), paused });
  return paused;
}

export async function requireService(clientId: string, service: CompanyService): Promise<void> {
  if ((await pausedServices(clientId)).has(service)) throw new Error(pausedMessage(service));
}
