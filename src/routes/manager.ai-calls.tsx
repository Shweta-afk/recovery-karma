import { createFileRoute } from "@tanstack/react-router";
import { AiTestView } from "@/components/ai-calls/ai-test-view";

// AI calls to our own team's phones (the manager of the AI test portfolio only; the server answers nobody else).
export const Route = createFileRoute("/manager/ai-calls")({
  head: () => ({ meta: [{ title: "AI Calls · SamvadX" }] }),
  component: AiTestView,
});
