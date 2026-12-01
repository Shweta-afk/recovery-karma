// Erases closed companies whose waiting period has ended (company-controls.ts). Server-only and
// imported only by src/server.ts, so none of it can reach the browser bundle.
import { getSupabaseAdmin, forgetCaller } from "./supabase-admin.server";
import { dueForErase } from "./company-controls";
import { CLIENT_COLS, companyLogins, loadClient, type ClientRow } from "./company-controls.server";
import { CALL_RECORDINGS_BUCKET } from "./telephony/recording-marker";
import { keptObjectPath } from "./telephony/recording-file";
import { DEAD_ACCOUNTS_BUCKET } from "./dead-account-archive.server";
import { SAVED_ARCHIVES_BUCKET } from "./saved-archives";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tables newer than generated types
const db = () => getSupabaseAdmin() as any;
const istToday = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

async function removeAll(bucket: string, paths: string[]) {
  for (let i = 0; i < paths.length; i += 500) {
    const { error } = await getSupabaseAdmin()
      .storage.from(bucket)
      .remove(paths.slice(i, i + 500));
    // A bucket that never existed (nothing stored) is fine.
    if (error && !/not found/i.test(error.message)) throw new Error(`${bucket}: ${error.message}`);
  }
}

async function allRows<T>(table: string, cols: string, clientId: string): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db()
      .from(table)
      .select(cols)
      .eq("client_id", clientId)
      .range(from, from + 999);
    if (error) throw new Error(`${table}: ${error.message}`);
    out.push(...((data ?? []) as T[]));
    if (!data || data.length < 1000) return out;
  }
}

/** Erase one closed company whose waiting period is over: files, then rows, then logins. */
export async function eraseCompany(clientId: string): Promise<string> {
  const c = await loadClient(clientId);
  if (!dueForErase(c, istToday())) throw new Error("Not due for erasing");

  const recordings = await allRows<{
    recording_object: string | null;
    recording_error: string | null;
  }>("telephony_calls", "recording_object, recording_error", c.id);
  await removeAll(
    CALL_RECORDINGS_BUCKET,
    recordings
      .map((r) => r.recording_object ?? keptObjectPath(r.recording_error))
      .filter((p): p is string => !!p),
  );
  const dead = await allRows<{ file_path: string }>("dead_account_files", "file_path", c.id);
  await removeAll(
    DEAD_ACCOUNTS_BUCKET,
    dead.map((r) => r.file_path),
  );
  const saved = await allRows<{ file_path: string }>("saved_archive_files", "file_path", c.id);
  await removeAll(
    SAVED_ARCHIVES_BUCKET,
    saved.map((r) => r.file_path),
  );

  // Logins to delete, read before the rows are anonymised (that clears auth_user_id).
  const logins = await companyLogins(c.id, false);

  const { data, error } = await db().rpc("erase_company_data", { p_client: c.id });
  if (error) throw new Error(error.message);

  for (const u of logins) {
    const { error: delErr } = await getSupabaseAdmin().auth.admin.deleteUser(u.auth_user_id);
    if (delErr) console.warn(`[company-controls] login ${u.id} not deleted:`, delErr.message);
    forgetCaller(u.auth_user_id);
  }
  return `Erased ${c.company_name}: ${JSON.stringify(data)}, ${logins.length} logins deleted`;
}

async function eraseDueCompanies(): Promise<void> {
  const { data, error } = await db()
    .from("clients")
    .select(CLIENT_COLS)
    .not("closed_at", "is", null)
    .is("erased_at", null)
    .lte("erase_after", istToday());
  if (error || !data) return;
  for (const c of data as ClientRow[]) {
    if (!dueForErase(c, istToday())) continue;
    try {
      const summary = await eraseCompany(c.id);
      console.info(`[company-controls] ${summary}`);
      await db().from("superadmin_activity_log").insert({
        superadmin_id: null,
        action: "company_erased",
        client_id: c.id,
        summary,
      });
    } catch (e) {
      console.warn(`[company-controls] erasing ${c.company_name} failed:`, e);
    }
  }
}

const g = globalThis as { __samvadxCompanyErasure?: ReturnType<typeof setInterval> };

/** Checked hourly: erases closed companies whose waiting period has ended. */
export function startCompanyErasure(): void {
  if (g.__samvadxCompanyErasure || typeof setInterval === "undefined") return;
  let running = false;
  const run = () => {
    if (running) return;
    running = true;
    void eraseDueCompanies()
      .catch((e) => console.warn("[company-controls] erasure check failed:", e))
      .finally(() => (running = false));
  };
  g.__samvadxCompanyErasure = setInterval(run, 60 * 60_000);
  (g.__samvadxCompanyErasure as unknown as { unref?: () => void }).unref?.();
}
