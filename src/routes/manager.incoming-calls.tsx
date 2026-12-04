import { createFileRoute } from "@tanstack/react-router";
import { IncomingCallsView } from "@/components/telephony/incoming-calls-view";

// Incoming calls: answered and missed, who took them, and missed callers called back.
export const Route = createFileRoute("/manager/incoming-calls")({
  head: () => ({ meta: [{ title: "Incoming Calls · SamvadX" }] }),
  component: () => <IncomingCallsView canCall={true} />,
});
