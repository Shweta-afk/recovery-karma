import { CallbackReminders } from "@/components/callback-reminders";
import { UnsavedOutcomes } from "@/components/unsaved-outcomes";
import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { CallSessionProvider } from "@/lib/call-session";
import { GlobalCallBar } from "@/components/global-call-bar";
import { ManualDialDock } from "@/components/manual-dial-dock";
import { IncomingCallPopup } from "@/components/incoming-call-popup";
import { BrowserPhone } from "@/components/telephony/browser-phone";
import { TeamPickerScreen } from "@/components/team-picker-screen";
import { homeRouteForRole, useAuth } from "@/lib/auth";
import { usePresenceHeartbeat } from "@/lib/use-presence-heartbeat";
import { useActiveTeam } from "@/lib/active-team-store";
import { AiLiveBar, AiQueueProvider } from "@/components/ai-calls/ai-live";
import { useEffect } from "react";
import { useNavigate } from "@tanstack/react-router";

export const Route = createFileRoute("/manager")({
  component: ManagerLayout,
});

function ManagerLayout() {
  const { user, loading } = useAuth();
  // Signed in on any page = present (Live Calls' Agents right now, Team Activity).
  usePresenceHeartbeat(!!user);
  const navigate = useNavigate();
  const managerId = user?.email ?? user?.id ?? "";
  // Admins aren't scoped to a single team (they see everything org-wide), so this hook only
  // matters — and is only called meaningfully — for role "manager"; harmless no-op otherwise
  // since managerId won't match any team's managerId for a non-manager.
  const { teams, activeTeam, setActiveTeam } = useActiveTeam(managerId);

  useEffect(() => {
    if (!loading && user && (user.role === "agent" || user.role === "auditor")) {
      navigate({ to: homeRouteForRole(user.role) });
    }
  }, [user, loading, navigate]);

  // AppShell shows "Loading…" and, once it's clear nobody is signed in, sends them to /login
  // (returning here afterwards). Returning null instead left a signed-out visitor — e.g. one
  // opening an invoice link from an email — on a blank page forever.
  if (loading || !user) return <AppShell>{null}</AppShell>;

  if (user.role === "agent" || user.role === "auditor") {
    return (
      <AppShell>
        <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 text-center p-8">
          <span className="text-4xl">🔒</span>
          <h2 className="text-lg font-semibold text-foreground">Access Restricted</h2>
          <p className="text-sm text-muted-foreground max-w-xs">
            This section is only available to managers and admins. Redirecting you to your
            dashboard…
          </p>
        </div>
      </AppShell>
    );
  }

  // Picking a team is scoped to the manager's operational pages (queue, portfolio, audit,
  // etc.) — dialing isn't team-scoped, so a manager on a fresh browser (no team saved to
  // localStorage yet, see active-team-store.ts) shouldn't lose Manual Dial while they pick.
  if (user.role === "manager" && teams.length > 1 && !activeTeam) {
    return (
      <CallSessionProvider>
        <AppShell>
          <TeamPickerScreen teams={teams} managerName={user.name} onPick={setActiveTeam} />
        </AppShell>
        <GlobalCallBar />
        <IncomingCallPopup />
        <ManualDialDock />
        <BrowserPhone />
        <CallbackReminders />
      </CallSessionProvider>
    );
  }

  // Mirrors dashboard.tsx. Agent Live View renders the real CallQueueContent, which calls
  // useCallSession() — mounted only above the dashboard's <Outlet/> until now, so opening that
  // tab threw "useCallSession must be used within CallSessionProvider" and blanked the page.
  //
  // A separate provider instance per route tree, matching the existing shape: a call started
  // under /manager lives for as long as the manager stays in that tree. GlobalCallBar comes
  // with it so an in-progress call stays visible while moving between manager pages, exactly
  // as it does for an agent.
  return (
    <CallSessionProvider>
      <AiQueueProvider>
        <AppShell>
          <AiLiveBar />
          <Outlet />
        </AppShell>
      </AiQueueProvider>
      <GlobalCallBar />
      <IncomingCallPopup />
      {/* Always-available manual dialer, bottom-left — see manual-dial-dock.tsx. */}
      <ManualDialDock />
      <BrowserPhone />
      <CallbackReminders profileRoute="/dashboard/debtors" />
      <UnsavedOutcomes />
    </CallSessionProvider>
  );
}
