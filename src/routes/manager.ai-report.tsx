import { createFileRoute } from "@tanstack/react-router";
import { AiReportView } from "@/components/ai-calls/ai-report-view";

// The AI's own report (the manager of an AI portfolio only; the server answers nobody else).
export const Route = createFileRoute("/manager/ai-report")({
  head: () => ({ meta: [{ title: "AI Report · SamvadX" }] }),
  component: AiReportView,
});
