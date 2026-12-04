// The one mute every call screen uses: the browser phone's real microphone (phone-status.ts).
import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import { isPhoneHeld, isPhoneMuted, mutePhone, subscribePhone } from "./phone-status";

export function usePhoneMute(): { muted: boolean; toggle: () => void } {
  const muted = useSyncExternalStore(subscribePhone, isPhoneMuted, () => false);
  const toggle = () => {
    if (!mutePhone(!isPhoneMuted())) {
      toast.error("Could not change the microphone — use the mute on your phone or headset");
    }
  };
  return { muted, toggle };
}

/** Whether the call is on hold on this computer. */
export function usePhoneHeld(): boolean {
  return useSyncExternalStore(subscribePhone, isPhoneHeld, () => false);
}
