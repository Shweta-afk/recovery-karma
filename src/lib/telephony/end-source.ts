// What ended a call (user, 2026-12-22: Abhiyanta's Productive Dial calls dropped a few seconds
// after the borrower answered, and the ledger only said "agent"). Every hang-up SamvadX sends
// to the calling service carries a source, stored on telephony_calls.end_source:
//   end_button / take_now / call_bar_end / manager_end_button — a button on a call screen;
//   live_calls_end — End on a line in the Live Calls box; run_stop — the dialer run stopped;
//   abandoned_dial — a dial the browser had given up on; cancelled_before_connect — Cancel
//   pressed while the call was being placed;
//   phone_ended:<cause> — the browser phone's call ended first, cause from sip-webphone:
//     local:<reason> (this phone hung up: phone_button, decline, app_end…),
//     remote_bye[: Reason] (the calling service sent BYE), media_failed, terminated.
// Pure — tested in scripts/end-source.test.ts.

/** The browser's word for it, made safe to store: short, plain characters only. */
export function cleanEndSource(source: unknown): string {
  if (typeof source !== "string") return "unspecified";
  const s = source
    .replace(/[^\w:;=.,\- ]/g, "")
    .trim()
    .slice(0, 120);
  return s || "unspecified";
}
