import { toast } from "sonner";
import { errorText, isServerDown } from "./app-error";

/** A failed Insights / CIBIL lookup. "Server down" (SamvadX's own balance with the provider ran
 *  out) is a warning, not a red error (user, 2026-12-07); everything else stays an error. */
export function showLookupError(e: unknown, fallback: string): void {
  const text = errorText(e, fallback);
  if (isServerDown(e)) toast.warning(text, { duration: 8000 });
  else toast.error(text);
}
