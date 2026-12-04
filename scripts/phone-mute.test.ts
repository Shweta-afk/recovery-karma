// Mute must silence the real microphone track, and "muted" may only show when it did. Until
// 2026-12-04 the call screen's Mute turned red while the borrower went on hearing the agent.
import { afterEach, describe, expect, test } from "bun:test";
import { SipWebphone } from "../src/lib/telephony/webrtc/sip-webphone";
import {
  isPhoneMuted,
  mutePhone,
  setPhoneMuteControl,
  setPhoneMuted,
  subscribePhone,
} from "../src/lib/telephony/phone-status";

function phoneOnCall(tracks: { kind: string; enabled: boolean }[]) {
  const phone = new SipWebphone(
    {} as ConstructorParameters<typeof SipWebphone>[0],
    { onCall: (c) => setPhoneMuted(!!c?.muted) },
    {} as HTMLAudioElement,
  );
  const inner = phone as unknown as { session: unknown; call: unknown };
  inner.session = {
    sessionDescriptionHandler: {
      peerConnection: { getSenders: () => tracks.map((track) => ({ track })) },
    },
  };
  inner.call = { id: "1", state: "connected", muted: false };
  setPhoneMuteControl((m) => phone.setMuted(m));
  return phone;
}

afterEach(() => {
  setPhoneMuteControl(null);
  setPhoneMuted(false);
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
