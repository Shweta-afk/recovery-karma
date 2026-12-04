// Mute must silence the real microphone track, and "muted" may only show when it did. Until
// 2026-12-04 the call screen's Mute turned red while the borrower went on hearing the agent.
import { afterEach, describe, expect, test } from "bun:test";
import { SipWebphone } from "../src/lib/telephony/webrtc/sip-webphone";
import {
  holdPhone,
  isPhoneHeld,
  isPhoneMuted,
  mutePhone,
  setPhoneControls,
  setPhoneHeld,
  setPhoneMuted,
  subscribePhone,
} from "../src/lib/telephony/phone-status";

function phoneOnCall(
  tracks: { kind: string; enabled: boolean }[],
  speaker = {} as HTMLAudioElement,
) {
  const phone = new SipWebphone(
    {} as ConstructorParameters<typeof SipWebphone>[0],
    {
      onCall: (c) => {
        setPhoneMuted(!!c?.muted);
        setPhoneHeld(!!c?.held);
      },
    },
    speaker,
  );
  const inner = phone as unknown as { session: unknown; call: unknown };
  inner.session = {
    sessionDescriptionHandler: {
      peerConnection: { getSenders: () => tracks.map((track) => ({ track })) },
    },
  };
  inner.call = { id: "1", state: "connected", muted: false };
  setPhoneControls({
    setMuted: (m) => phone.setMuted(m),
    setHeld: (h) => phone.setHeld(h),
    sendDtmf: (k) => phone.sendDtmf(k),
  });
  return phone;
}

afterEach(() => {
  setPhoneControls(null);
  setPhoneMuted(false);
  setPhoneHeld(false);
});

describe("mute", () => {
  test("turns the microphone off and on, and tells every mute button", () => {
    const mic = { kind: "audio", enabled: true };
    phoneOnCall([mic]);
    let told = 0;
    const stop = subscribePhone(() => told++);
    expect(mutePhone(true)).toBe(true);
    expect(mic.enabled).toBe(false);
    expect(isPhoneMuted()).toBe(true);
    expect(mutePhone(false)).toBe(true);
    expect(mic.enabled).toBe(true);
    expect(isPhoneMuted()).toBe(false);
    expect(told).toBe(2);
    stop();
  });

  test("never shows muted when no microphone was turned off", () => {
    expect(mutePhone(true)).toBe(false); // no browser phone
    phoneOnCall([]);
    expect(mutePhone(true)).toBe(false);
    expect(isPhoneMuted()).toBe(false);
  });
});

describe("hold", () => {
  test("silences both sides, and a call muted before the hold is still muted after it", () => {
    const mic = { kind: "audio", enabled: true };
    const speaker = { muted: false } as HTMLAudioElement;
    phoneOnCall([mic], speaker);
    expect(holdPhone(true)).toBe(true);
    expect([mic.enabled, speaker.muted, isPhoneHeld()]).toEqual([false, true, true]);
    mutePhone(true);
    expect(holdPhone(false)).toBe(true);
    expect([mic.enabled, speaker.muted, isPhoneHeld()]).toEqual([false, false, false]);
    mutePhone(false);
    expect(mic.enabled).toBe(true);
  });

  test("unmuting during a hold does not let the borrower hear the agent", () => {
    const mic = { kind: "audio", enabled: true };
    phoneOnCall([mic]);
    holdPhone(true);
    mutePhone(false);
    expect(mic.enabled).toBe(false);
  });
});
