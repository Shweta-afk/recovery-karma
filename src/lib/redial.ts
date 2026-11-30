/**
 * "Call again" from anywhere in the app (2026-11-30: Activity History rows get a Call button like
 * Call Queue's). The page fires this event; the Manual Dial dock, mounted in the agent and manager
 * layouts, places the call — so it is matched to the borrower's account by number, uses the
 * company's Manual Dial numbers and opens the same call screen as any manual call. One place
 * dials; no page grows its own call state.
 */
export const REDIAL_EVENT = "samvadx:redial";

export interface RedialRequest {
  phone: string;
  /** Shown when the number matches no account. */
  name?: string;
}

export function requestRedial(req: RedialRequest): void {
  window.dispatchEvent(new CustomEvent<RedialRequest>(REDIAL_EVENT, { detail: req }));
}
