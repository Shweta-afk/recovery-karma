import { Link, useRouterState } from "@tanstack/react-router";
import { CONTRACTS_VISIBLE_TO_COMPANIES } from "@/lib/contracts";
import {
  LayoutDashboard,
  PhoneCall,
  Users,
  MessageSquare,
  History,
  CreditCard,
  FileBarChart,
  Upload,
  UserCog,
  Settings,
  BarChart3,
  Layers,
  AudioLines,
  FolderOpen,
  Timer,
  RadioTower,
  Building2,
  Wallet,
  Sparkles,
  DatabaseBackup,
  FileText,
  IndianRupee,
  HelpCircle,
  FileSignature,
  Archive,
  Headphones,
  ListChecks,
  Star,
  FileSpreadsheet,
  Stethoscope,
  Kanban,
  Presentation,
  Megaphone,
  Contact,
  UserPlus,
  TableProperties,
  MessageCircleQuestion,
  Gauge,
  PhoneIncoming,
  Hash,
  Bot,
} from "lucide-react";
import { useCompanyFeatures } from "@/lib/use-company-features";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { homeRouteForRole, type Role } from "@/lib/auth";

const agentItems = [
  { title: "Dashboard", url: "/dashboard", icon: LayoutDashboard },
  { title: "Call Queue", url: "/dashboard/call-queue", icon: PhoneCall },
  { title: "Activity History", url: "/dashboard/history", icon: History },
  { title: "Debtors", url: "/dashboard/debtors", icon: Users },
  { title: "Messages", url: "/dashboard/messages", icon: MessageSquare },
  { title: "Payments", url: "/dashboard/payments", icon: CreditCard },
  { title: "Reports", url: "/dashboard/reports", icon: FileBarChart },
  { title: "My Call Reviews", url: "/dashboard/my-reviews", icon: Star },
];

const managerItems = [
  { title: "Dashboard", url: "/manager", icon: BarChart3 },
  { title: "Call Queue", url: "/manager/queue", icon: PhoneCall },
  // Only the manager of the AI test portfolio (features.aiCalls).
  { title: "AI Calls", url: "/manager/ai-calls", icon: Bot },
  { title: "AI Report", url: "/manager/ai-report", icon: BarChart3 },
  { title: "Live Calls", url: "/manager/live-calls", icon: RadioTower },
  { title: "Incoming Calls", url: "/manager/incoming-calls", icon: PhoneIncoming },
  { title: "Number Usage", url: "/manager/number-usage", icon: Hash },
  { title: "Call History", url: "/dashboard/history", icon: History },
  { title: "Team Activity", url: "/manager/activity", icon: Timer },
  { title: "Portfolio Overview", url: "/manager/portfolio", icon: FolderOpen },
  { title: "Portfolio Upload", url: "/manager/upload", icon: Upload },
  { title: "Call Audit", url: "/manager/audit", icon: AudioLines },
  // Reuses the agent route, same as Call History above. A manager had no way to reach payments
  // at all, which meant the bank paid-file they upload themselves (Portfolio Overview ->
  // Upload Paid File) had nowhere to show up — the rows render as "Bank Reported" here.
  // Both reuse the agent routes, same as Call History. The debtors page is role-aware: a
  // manager sees their active team's whole book rather than the (empty) set assigned to them.
  { title: "Debtors", url: "/dashboard/debtors", icon: Users },
  { title: "Payments", url: "/dashboard/payments", icon: CreditCard },
  { title: "Reports", url: "/manager/reports", icon: FileBarChart },
  { title: "Collection MIS", url: "/manager/mis", icon: TableProperties },
  { title: "Feedback File", url: "/manager/feedback-file", icon: FileSpreadsheet },
  { title: "Settings", url: "/dashboard/settings", icon: Settings },
];

const adminItems = [
  { title: "Overview", url: "/admin", icon: LayoutDashboard },
  { title: "Live Calls", url: "/admin/live-calls", icon: RadioTower },
  { title: "Incoming Calls", url: "/admin/incoming-calls", icon: PhoneIncoming },
  { title: "Number Usage", url: "/admin/number-usage", icon: Hash },
  { title: "Users", url: "/admin/users", icon: UserCog },
  { title: "Teams", url: "/admin/teams", icon: Users },
  { title: "Reports", url: "/admin/reports", icon: BarChart3 },
  { title: "Manager Scorecard", url: "/admin/manager-scorecard", icon: Gauge },
  { title: "Collection MIS", url: "/admin/mis", icon: TableProperties },
  { title: "AI Calling", url: "/admin/ai-calling", icon: Bot },
  { title: "AI Report", url: "/admin/ai-report", icon: BarChart3 },
  { title: "Feedback File", url: "/admin/feedback-file", icon: FileSpreadsheet },
  { title: "Call Auditor", url: "/auditor", icon: Headphones },
  { title: "Insights", url: "/admin/insights", icon: Sparkles },
  { title: "Archive History", url: "/admin/archive", icon: DatabaseBackup },
  { title: "Portfolio Assignment", url: "/admin/portfolio", icon: Layers },
  // Invoices from SamvadX, plus terms & agreements while CONTRACTS_VISIBLE_TO_COMPANIES is on.
  {
    title: CONTRACTS_VISIBLE_TO_COMPANIES ? "Billing & Agreements" : "Billing",
    url: "/admin/billing",
    icon: FileSignature,
  },
  // Questions SamvadX raised with this company (superadmin → company → Controls).
  { title: "Questions from SamvadX", url: "/admin/questions", icon: MessageCircleQuestion },
  { title: "System Settings", url: "/admin/settings", icon: Settings },
];

const auditorItems = [
  { title: "Overview", url: "/auditor", icon: LayoutDashboard },
  { title: "Audit Queue", url: "/auditor/queue", icon: ListChecks },
  { title: "All Calls", url: "/auditor/calls", icon: Headphones },
  { title: "Teams & Managers", url: "/auditor/teams", icon: Users },
  { title: "Reports", url: "/auditor/reports", icon: FileSpreadsheet },
];

const superadminItems = [
  { title: "Overview", url: "/superadmin", icon: LayoutDashboard },
  { title: "Companies", url: "/superadmin/companies", icon: Building2 },
  { title: "Health Check", url: "/superadmin/health", icon: Stethoscope },
  { title: "AI Calling", url: "/superadmin/ai-calls", icon: Bot },
  { title: "Numbers & Lines", url: "/superadmin/numbers", icon: PhoneCall },
  { title: "Calling Tracker", url: "/superadmin/tracker", icon: ListChecks },
  { title: "Insights Wallet", url: "/superadmin/wallet", icon: Wallet },
  { title: "Insights Activity", url: "/superadmin/insights", icon: Sparkles },
  { title: "Invoices", url: "/superadmin/invoices", icon: FileText },
  { title: "Revenue", url: "/superadmin/revenue", icon: IndianRupee },
  { title: "Contracts", url: "/superadmin/contracts", icon: FileSignature },
  { title: "Saved Archives", url: "/superadmin/archives", icon: Archive },
  { title: "Superadmin Activity", url: "/superadmin/activity", icon: History },
  { title: "Help", url: "/superadmin/help", icon: HelpCircle },
];

// Sales portal (2026-11-27): salespeople, and superadmins (who also manage the team).
const salesItems = [
  { title: "Pipeline", url: "/sales", icon: Kanban },
  { title: "Leads & Prospects", url: "/sales/leads", icon: Contact },
  { title: "Demos", url: "/sales/demos", icon: Presentation },
  { title: "Clients", url: "/sales/clients", icon: Building2 },
  { title: "Invoice requests", url: "/sales/invoice-requests", icon: FileText },
  { title: "Updates", url: "/sales/updates", icon: Megaphone },
  { title: "Reports", url: "/sales/reports", icon: BarChart3 },
];
const salesAdminItems = [
  { title: "Sales Team", url: "/sales/team", icon: UserPlus },
  { title: "Sales Activity", url: "/sales/activity", icon: History },
];

export function AppSidebar({ role }: { role: Role }) {
  // Sellable features stay out of the menu for companies that don't have them.
  const features = useCompanyFeatures();
  const showItem = (item: { url: string }) =>
    (!item.url.endsWith("/mis") || features.misReports) &&
    (item.url !== "/manager/ai-calls" || features.aiCalls) &&
    (item.url !== "/admin/ai-calling" || features.aiCalling) &&
    (!item.url.endsWith("/ai-report") || features.aiReport);
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  const isActive = (url: string) =>
    url === "/manager" ||
    url === "/admin" ||
    url === "/superadmin" ||
    url === "/auditor" ||
    url === "/sales"
      ? pathname === url
      : pathname.startsWith(url);

  return (
    <Sidebar collapsible="offcanvas">
      <SidebarHeader className="border-b border-sidebar-border px-4 py-4">
        {/* The role's own landing page, NOT a hardcoded /dashboard - that dropped
            managers and admins onto the agent dashboard. */}
        <Link to={homeRouteForRole(role)} className="flex flex-col items-start gap-1.5">
          <div className="rounded-md px-3 py-1.5 dark:bg-white">
            <img src="/logo.png" alt="SamvadX" className="h-7 w-auto object-contain" />
          </div>
        </Link>
      </SidebarHeader>

      <SidebarContent>
        {/* Agent workspace — agents only. Managers/admins aren't individually assigned
            debtors, so these per-agent pages would just show empty/irrelevant data. */}
        {role === "agent" && (
          <SidebarGroup>
            <SidebarGroupLabel>Agent Workspace</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {agentItems.map((item) => (
                  <SidebarMenuItem key={item.url}>
                    <SidebarMenuButton asChild isActive={isActive(item.url)}>
                      <Link to={item.url}>
                        <item.icon />
                        <span>{item.title}</span>
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}

        {/* Manager — manager only. Admins get their own Administration section below
            instead — they don't need the day-to-day call queue/audit/portfolio-upload
            operational views a manager uses. */}
        {role === "manager" && (
          <SidebarGroup>
            <SidebarGroupLabel>Manager</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {managerItems.filter(showItem).map((item) => (
                  <SidebarMenuItem key={item.url}>
                    <SidebarMenuButton asChild isActive={isActive(item.url)}>
                      <Link to={item.url}>
                        <item.icon />
                        <span>{item.title}</span>
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}

        {/* Admin — visible to admin only */}
        {role === "admin" && (
          <SidebarGroup>
            <SidebarGroupLabel>Administration</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {adminItems.filter(showItem).map((item) => (
                  <SidebarMenuItem key={item.url}>
                    <SidebarMenuButton asChild isActive={isActive(item.url)}>
                      <Link to={item.url}>
                        <item.icon />
                        <span>{item.title}</span>
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}

        {role === "auditor" && (
          <SidebarGroup>
            <SidebarGroupLabel>Call Auditor</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {auditorItems.map((item) => (
                  <SidebarMenuItem key={item.url}>
                    <SidebarMenuButton asChild isActive={isActive(item.url)}>
                      <Link to={item.url}>
                        <item.icon />
                        <span>{item.title}</span>
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}

        {/* Superadmin — spans every company, so it gets none of the client-scoped groups above */}
        {role === "superadmin" && (
          <SidebarGroup>
            <SidebarGroupLabel>Platform</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {superadminItems.map((item) => (
                  <SidebarMenuItem key={item.url}>
                    <SidebarMenuButton asChild isActive={isActive(item.url)}>
                      <Link to={item.url}>
                        <item.icon />
                        <span>{item.title}</span>
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
        {(role === "sales" || role === "superadmin") && (
          <SidebarGroup>
            <SidebarGroupLabel>Sales</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {[...salesItems, ...(role === "superadmin" ? salesAdminItems : [])].map((item) => (
                  <SidebarMenuItem key={item.url}>
                    <SidebarMenuButton asChild isActive={isActive(item.url)}>
                      <Link to={item.url}>
                        <item.icon />
                        <span>{item.title}</span>
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
      </SidebarContent>
    </Sidebar>
  );
}
