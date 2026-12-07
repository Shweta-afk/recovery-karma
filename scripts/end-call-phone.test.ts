import { describe, expect, test } from "bun:test";
import { phoneStillOnCallSince, setPhoneInCall } from "../src/lib/telephony/phone-status";

// End Call re-checks the browser phone a moment later (use-single-call.ts hangUpBrowserPhone).
// It must only ever retry on the call End was pressed on — never on the next call.
describe("phoneStillOnCallSince", () => {
  test("same call still connected after End → true", () => {
    setPhoneInCall(false);
    setPhoneInCall(true);
    const pressedAt = Date.now() + 1;
    expect(phoneStillOnCallSince(pressedAt)).toBe(true);
  });

  test("call ended after End, next call already up → false", async () => {
    setPhoneInCall(true);
    const pressedAt = Date.now();
    await new Promise((r) => setTimeout(r, 5));
    setPhoneInCall(false); // the old call let go
    setPhoneInCall(true); // Progressive Dial's next borrower
    expect(phoneStillOnCallSince(pressedAt)).toBe(false);
  });

  test("phone idle → false", () => {
    setPhoneInCall(false);
    expect(phoneStillOnCallSince(Date.now() + 1)).toBe(false);
  });
});
