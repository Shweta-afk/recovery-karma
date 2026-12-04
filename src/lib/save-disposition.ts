// Saving a call's form without losing it. The form closes at once so the agent can move on, but
// "Call logged" used to appear before anything was saved, and a failed save was a 4-second error
// with the typed outcome gone (2026-12-04). Now the outcome is kept in this browser until it, its
// reminder and its settlement proposal are saved (outcome-outbox.ts), and retried by itself.
// Safe to repeat: the call log, reminder and proposal each keep their id.
import { toast } from "sonner";
import { errorText } from "./app-error";
import { getAccessToken } from "./access-token";
import { requestSettlement } from "./case-actions.server";
import { isUuid, saveDisposition, type DispositionRecord } from "./disposition-store";
import { dropOutcome, keepOutcome, unsavedOutcomes } from "./outcome-outbox";
import { reminderFor, saveReminder } from "./reminder-store";

const saving = new Set<string>();

export async function saveDispositionKeepingIt(
  record: DispositionRecord,
  onSaved?: () => void,
): Promise<void> {
  if (saving.has(record.id)) return;
  saving.add(record.id);
  const kept = keepOutcome(record);
  const toastId = `unsaved-${record.id}`;
  let logged = false;
  try {
    await saveDisposition(record);
    logged = true;
    const reminder = reminderFor(record);
    if (reminder) await saveReminder(reminder);
    if (record.outcome === "settlement" && record.settlementAmount && isUuid(record.debtorId)) {
      await requestSettlement({
        data: {
          accessToken: await getAccessToken(),
          id: record.id,
          debtorId: record.debtorId,
          amount: record.settlementAmount,
          payBy: record.settlementDate || undefined,
          notes: record.notes.slice(0, 1000),
        },
      });
    }
    dropOutcome(record.id);
    toast.dismiss(toastId);
    if (reminder) toast(`Reminder set for ${reminder.dueDate}`, { icon: "🔔" });
  } catch (e) {
    const who = record.debtorName || record.phone;
    toast.error(
      logged
        ? `${who}: the call is saved, but not its reminder or settlement`
        : `${who}: the call outcome is not saved yet`,
      {
        id: toastId,
        description: `${errorText(e, "Check your internet.")} ${kept ? "It is kept on this computer and tried again every minute." : "Keep this page open until it is saved."}`,
        duration: Infinity,
        action: {
          label: "Try again",
          onClick: () => void saveDispositionKeepingIt(record, onSaved),
        },
      },
    );
    return;
  } finally {
    saving.delete(record.id);
  }
  onSaved?.();
}

/** Anything this person left unsaved, from this page or an earlier one. `minAgeMs` leaves alone a
 *  save another tab may still be making. */
export function retryUnsavedOutcomes(agentId: string, minAgeMs = 45_000): void {
  for (const r of unsavedOutcomes()) {
    if (r.agentId !== agentId || Date.now() - Date.parse(r.time) < minAgeMs) continue;
    void saveDispositionKeepingIt(r, () =>
      toast.success(`${r.debtorName || r.phone}: the call outcome is now saved`),
    );
  }
}
