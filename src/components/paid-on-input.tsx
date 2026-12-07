import { useEffect } from "react";
import { Input } from "@/components/ui/input";
import { todayIstKey } from "@/lib/date-filter";

/** The day the borrower paid. Starts on today; earlier days can be picked, later ones can't. */
export function PaidOnInput({
  value,
  onChange,
}: {
  value: string;
  onChange: (day: string) => void;
}) {
  useEffect(() => {
    if (!value) onChange(todayIstKey());
    // Only when the field appears: filling it in again would fight someone typing a date.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="space-y-1">
      <label className="text-xs text-muted-foreground">Paid On</label>
      <Input
        type="date"
        aria-label="Paid on"
        max={todayIstKey()}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-9"
      />
    </div>
  );
}
