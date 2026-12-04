// Callback / PTP reminders, on every page of the agent's and manager's app (user, 2026-12-01:
// "when agents get call backs they don't get to know"). Checks every minute: a reminder from an
// earlier day pops at once, today's at its time. The popup stays until the agent closes it, and
// the browser also shows a system notification when allowed, so it is seen even on another tab.
import { useEffect } from "react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { useAuth } from "@/lib/auth";
import { todayIstKey } from "@/lib/date-filter";
import {
  FOLLOW_UP,
  getDueReminders,
  markReminderNotified,
  refreshReminders,
} from "@/lib/reminder-store";

const CHECK_MS = 60_000;
const REFRESH_EVERY = 5; // checks (≈ 5 minutes) between re-reading reminders from the database

function istHHMM(): string {
  return new Date().toLocaleTimeString("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function CallbackReminders({ profileRoute }: { profileRoute?: "/dashboard/debtors" }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const me = user?.email ?? "";

  useEffect(() => {
    if (!me) return;
    let live = true;
    let tick = 0;
    const shown = new Set<string>();

    const check = async () => {
      if (tick++ % REFRESH_EVERY === 0) await refreshReminders().catch(() => {});
      if (!live) return;
      for (const r of getDueReminders(me, todayIstKey(), istHHMM())) {
        if (shown.has(r.id)) continue;
        shown.add(r.id);
        // "Create Follow-up" saves a callback reminder whose message is the person's own note.
        const note = r.message.startsWith(FOLLOW_UP) ? r.message.slice(FOLLOW_UP.length) : null;
        const title =
          note !== null
            ? "Follow-up due now"
            : r.kind === "callback"
              ? "Callback due now"
              : "Payment promise due";
        const when = r.dueTime ? ` at ${r.dueTime.slice(0, 5)}` : "";
        toast(title, {
          id: `reminder-${r.id}`,
          icon: "🔔",
          duration: Infinity,
          closeButton: true,
          description: `${r.debtorName || "Borrower"}${r.phone ? ` · ${r.phone}` : ""} — due ${r.dueDate}${when}${note ? `. ${note}` : ""}`,
          action:
            profileRoute && r.debtorId
              ? {
                  label: "Open",
                  onClick: () =>
                    void navigate({ to: profileRoute, search: { debtor: r.debtorId } as never }),
                }
              : undefined,
        });
        try {
          if (typeof Notification !== "undefined" && Notification.permission === "granted") {
            new Notification(`${title}: ${r.debtorName || "borrower"}`, {
              body: `Due ${r.dueDate}${when}`,
              tag: `reminder-${r.id}`,
            });
          }
        } catch {
          /* notifications are a bonus */
        }
        markReminderNotified(r.id).catch(() => {});
      }
    };

    // Ask once for system notifications so a reminder reaches an agent on another tab.
    try {
      if (typeof Notification !== "undefined" && Notification.permission === "default") {
        void Notification.requestPermission();
      }
    } catch {
      /* ignore */
    }
    void check();
    const t = setInterval(() => void check(), CHECK_MS);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [me, navigate, profileRoute]);

  return null;
}
