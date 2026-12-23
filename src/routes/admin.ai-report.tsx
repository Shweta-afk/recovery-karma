import { createFileRoute } from "@tanstack/react-router";
import { AiReportView } from "@/components/ai-calls/ai-report-view";

export const Route = createFileRoute("/admin/ai-report")({
  head: () => ({ meta: [{ title: "AI Report · SamvadX" }] }),
  component: AiReportView,
});
