import { createFileRoute } from "@tanstack/react-router";
import { NumberUsageView } from "@/components/telephony/number-usage-view";

// Calling numbers: each manager's share of Manual Dial and Call Queue calls, and portfolios short
// of numbers.
export const Route = createFileRoute("/manager/number-usage")({
  head: () => ({ meta: [{ title: "Number Usage · SamvadX" }] }),
  component: NumberUsageView,
});
