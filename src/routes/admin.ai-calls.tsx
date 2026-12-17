import { createFileRoute } from "@tanstack/react-router";
import { AiTestView } from "@/components/ai-calls/ai-test-view";

// AI calls to our own team's phones (pilot company only; the server answers nobody else).
export const Route = createFileRoute("/admin/ai-calls")({
  head: () => ({ meta: [{ title: "AI Calls · SamvadX" }] }),
  component: AiTestView,
});
