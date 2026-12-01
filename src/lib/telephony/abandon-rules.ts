// Pure rules for a dial the browser gave up on (server.ts abandonDial / startCall). Tested in
// scripts/abandon-dial.test.ts.

/** A token the browser makes per dial: letters, digits and dashes, 8–64 long. */
export function validDialToken(t: unknown): t is string {
  return typeof t === "string" && /^[A-Za-z0-9-]{8,64}$/.test(t);
}

/**
 * What to do with the ledger row of an abandoned dial:
 *  - "none": already over.
 *  - "mark": close it in the ledger only. The agent is already on a NEWER call on the same
 *    extension, and the calling service hangs up by extension + number — asking it to hang up
 *    could end the live conversation (user, 2026-12-01: "the customer was talking and it got cut").
 *  - "hangup": end it with the calling service.
 */
export function abandonAction(
  row: { ended_at: string | null },
  newerCallOnExtension: boolean,
): "none" | "mark" | "hangup" {
  if (row.ended_at) return "none";
  return newerCallOnExtension ? "mark" : "hangup";
}
