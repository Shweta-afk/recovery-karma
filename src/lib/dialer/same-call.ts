// Pure: which call on screen a dial's status belongs to (use-single-call.ts). Tested in
// scripts/same-call.test.ts.

/** Whether the call on screen is the one dial `debtorId` / `providerCallId` was placed for. A
 *  call whose id is not known yet is matched by its borrower, never by "has no id": that let a
 *  late status of the PREVIOUS call land on the next borrower's screen and end it. */
export function isSameCall(
  c: { debtor: { id: string }; providerCallId?: string },
  debtorId: string,
  providerCallId: string,
): boolean {
  return c.providerCallId ? c.providerCallId === providerCallId : c.debtor.id === debtorId;
}
