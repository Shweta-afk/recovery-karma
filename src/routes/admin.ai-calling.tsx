import { createFileRoute } from "@tanstack/react-router";
import { AiAdminView } from "@/components/ai-calls/ai-admin-view";

export const Route = createFileRoute("/admin/ai-calling")({
  head: () => ({ meta: [{ title: "AI Calling · SamvadX" }] }),
  component: AiAdminView,
});
